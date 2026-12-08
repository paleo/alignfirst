import { type ChildProcess, spawn } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { type DevCommand, renderDevHelp } from "./cli.js";
import { MAX_DEV_DURATION_MINUTES } from "./config.js";
import { findDevServerRunState, readDevServerStates } from "./dev-run-state.js";
import {
  type DevSetupContext,
  type DevSetupInput,
  type DevSetupOptions,
  type RunFilesInputsProvider,
  runDevSetup,
  admitDevWorkspace,
} from "./dev-setup.js";
import {
  type DevServerEntry,
  type DevServerStopClaim,
  assertNoPendingCleanup,
  claimDevServerStop,
  completeDevServerCleanup,
  devServerStopInProgressError,
  hasLiveSpawnPids,
  liveDevServers,
  evictOldest,
  findOwnEntry,
  listDevServers,
  type PortsLookup,
  printActiveServers,
  pruneAndPersist,
  registerDevServer,
  readDevServers,
  releaseDevServerStopClaim,
  stopAllRegistered,
} from "./dev-servers-registry.js";
import { stopTarget } from "./target-stop.js";
import { claimStartup, releaseStartup } from "./startup-ownership.js";
import type { StartupOwner } from "./startup-registry.js";
import { ConfigError, errorMessage, StartupError, WorkspaceError } from "./errors.js";
import type { RunFileEntry } from "./file-entries.js";
import { SETUP_LOG_NAME, WATCHDOG_LOG_NAME, watchdogLogPath } from "./helpers.js";
import {
  awaitAllReady,
  followLogFile,
  handleStartupFailure,
  LOG_TAIL_LINES,
  type PollableServer,
  replayTail,
} from "./log-polling.js";
import { defaultCommands, devCmd, installedCliCommand } from "./invocation.js";
import type { WorkspaceOperation, WorkspaceOutput } from "./operation.js";
import {
  canonicalCwd,
  detectPortConflicts,
  type PortConflict,
  type PortHolder,
  type SweepPort,
  sweepStalePorts,
  waitForPortsFree,
} from "./port-holder.js";
import { type DevPortsConfig, type ResolvedDevPorts, resolveDevPortsConfig } from "./ports.js";
import { isProcessAlive, killProcessGroup, stopProcessGroup } from "./process-control.js";
import { assertRegistryOwnership } from "./registry-ownership.js";
import { runtimeDirForTarget, resolveWorkspaceStorage, type WorkspaceStorage } from "./storage.js";
import { assertRuntimeOwnership } from "./runtime-ownership.js";
import { resolveServers } from "./server-descriptor.js";
import type {
  CallbackServer,
  ResolvedSpawnServer,
  ResolvedServerDescriptor,
  ServerContext,
  ServerDescriptor,
  SpawnServer,
} from "./server-descriptor.js";
import {
  type WorkspaceRecipe,
  assertWorkspaceRecipe,
  assertWorkspaceCleanupComplete,
  findWorkspaceByPath,
  readWorkspaces,
  registryDirFor,
  resolveCurrentWorkspace,
  type ResolvedWorkspace,
  storedPortsOf,
} from "./workspaces.js";
import { detectWorktree, getWorktreeBranch, type WorktreeContext } from "./worktree.js";

const LIVENESS_POLL_MS = 1000;
const WATCHDOG_ACK_TIMEOUT_MS = 10_000;
const WATCHDOG_READY_MESSAGE = "ready\n";
const RESERVED_SPAWN_LOG_NAMES = new Set([
  SETUP_LOG_NAME.toLowerCase(),
  WATCHDOG_LOG_NAME.toLowerCase(),
]);

export type { CallbackServer, ServerContext, ServerDescriptor, SpawnServer };

/** Configuration accepted by {@link runDevServer}. */
export interface DevServerConfig {
  recipe: WorkspaceRecipe;
  storage?: WorkspaceStorage;
  /** Per-worktree runtime directory, relative to the worktree root (e.g. `.data`). */
  runtimeDir: string;
  /** Maximum concurrent dev environments across worktrees. Zero or omission means unlimited. */
  maxConcurrentDevServers?: number;
  /** Resolved duration of the run. Undefined means unlimited. */
  maxDurationMinutes?: number;
  /** Evaluated only for a real start, before any startup mutation. */
  resolveStartSettings?: () => DevStartSettings;
  /** The project's port range and the ports declared in it. Omit for a portless dev-server. */
  ports?: DevPortsConfig;
  /**
   * Gitignored files that carry ports or are needed only to run. `dev setup` writes them. Before a
   * start, it creates the missing ones, and rewrites the others only when the ports or the
   * `runFilesInputs` changed since the last write.
   */
  runFiles?: RunFileEntry[];
  /**
   * The values the run files depend on besides the ports, such as the environment variables their
   * patches read. A start rewrites the run files when one changes. `undefined` values are ignored.
   */
  runFilesInputs?: RunFilesInputsProvider;
  signal?: AbortSignal;
  /**
   * Workspace infrastructure: database, seed. Runs once per workspace, at its first `dev setup`,
   * and again with `dev setup --force`. MUST be idempotent. Names every resource it creates after
   * the workspace, so `WorkspaceConfig.purgeInfrastructure` finds it by name.
   */
  setup?: (ctx: DevSetupContext) => Promise<void> | void;
  /** One entry per server to start. Started in array order; stopped in reverse order. */
  servers: ServerDescriptor[];
  /** Builds the post-start summary printed to stdout. Defaults to a generic layout. */
  formatSummary?: DevSummaryFormatter;
}

export interface DevStartSettings {
  maxConcurrentDevServers?: number;
  /** Resolved duration of the run. Undefined means unlimited. */
  maxDurationMinutes?: number;
}

export type DevSummaryFormatter = (ctx: DevServerSummaryContext) => string | Promise<string>;

function logFileFor(runtimeDir: string, name: string): string {
  return resolve(runtimeDir, "logs", `${encodeURIComponent(name)}.log`);
}

/**
 * Context passed to {@link DevServerConfig.formatSummary}. `port` and `pid` are present only for
 * `kind: "spawn"` servers; callback servers expose neither.
 */
export interface DevServerSummaryContext {
  signal?: AbortSignal;
  workspace: ResolvedWorkspace;
  ports: Record<string, number>;
  servers: { server: ResolvedServerDescriptor; port?: number; pid?: number; logFile?: string }[];
}

export async function runDevServer(
  config: DevServerConfig,
  operation: WorkspaceOperation & { command: DevCommand },
): Promise<void> {
  if (operation.command.kind === "help") {
    operation.output.text(renderDevHelp(operation.commands ?? defaultCommands));
    return;
  }
  installedCliCommand(operation.invocation, []);
  const kernel = createKernel(config, operation);
  assertRegistryOwnership(
    kernel.worktree.mainWorktree,
    kernel.worktree.currentWorktree,
    kernel.registryDir,
  );
  readDevServers(kernel.worktree.mainWorktree, kernel.registryDir);
  const registered = findWorkspaceByPath(
    readWorkspaces(kernel.worktree.mainWorktree, kernel.registryDir),
    kernel.worktree.currentWorktree,
  );
  if (registered && operation.command.kind !== "list" && operation.command.kind !== "status") {
    assertWorkspaceRecipe(registered.entry.worktree, registered.entry.recipe, config.recipe);
  }
  if (["foreground", "up", "restart", "setup"].includes(operation.command.kind)) {
    assertWorkspaceCleanupComplete(registered?.entry);
  }
  await dispatch(operation.command, kernel);
}

/** Per-invocation state shared by every dev-server command. */
interface DevKernel extends WorkspaceOperation {
  config: RuntimeDevConfig;
  /** The validated `ports` group. `undefined` for a portless dev-server. */
  ports?: ResolvedDevPorts;
  worktree: WorktreeContext;
  /** Absolute shared registry address, independent of the target runtime directory. */
  registryDir: string;
}

interface RuntimeDevConfig extends DevServerConfig {
  output: WorkspaceOutput;
}

function createKernel(config: DevServerConfig, operation: WorkspaceOperation): DevKernel {
  const ports = config.ports === undefined ? undefined : resolveDevPortsConfig(config.ports);
  checkSpawnPortNames(config.servers, ports);
  const worktree = detectWorktree(operation.cwd);
  return {
    ...operation,
    config: { ...config, output: operation.output },
    ports,
    worktree,
    registryDir:
      config.storage?.registryDir ??
      resolve(worktree.mainWorktree, registryDirFor(config.runtimeDir)),
  };
}

function checkSpawnPortNames(
  servers: ServerDescriptor[],
  ports: ResolvedDevPorts | undefined,
): void {
  for (const server of servers) {
    if (server.kind !== "spawn" || typeof server.port !== "string") continue;
    if (ports === undefined) {
      throw new ConfigError(
        `Config error: server "${server.name}" names the port "${server.port}", but the ` +
          "dev-server config declares no `ports`.",
      );
    }
    if (!ports.names.includes(server.port)) {
      throw new ConfigError(
        `Config error: server "${server.name}" names the port "${server.port}", absent from ` +
          "`ports.declare`.",
      );
    }
  }
}

async function dispatch(command: DevCommand, kernel: DevKernel): Promise<void> {
  const { worktree, registryDir } = kernel;
  switch (command.kind) {
    case "list":
      await listDevServers(worktree.mainWorktree, registryDir, kernel.output);
      return;
    case "down":
      if (command.all) {
        await stopAllRegistered({
          mainWorktree: worktree.mainWorktree,
          registryDir,
          stopTarget: (target) => dispatchStop(kernel, target),
          output: kernel.output,
        });
      } else {
        await stopLocal(kernel, command.retainCleanup);
      }
      return;
    case "up":
      await start(kernel, { evict: command.evict, restart: command.restart });
      return;
    case "restart":
      await start(kernel, { evict: command.evict, restart: true });
      return;
    case "status":
      await printStatus(kernel);
      return;
    case "foreground":
      await runForeground(kernel, { evict: command.evict, restart: command.restart });
      return;
    case "setup":
      await runDevSetup(devSetupInput(kernel, { ...command, beforeStart: false }));
      kernel.output.text("Dev setup done.");
      return;
    case "expire":
      await expireAtDeadline(kernel, command.instanceId, command.ackFd);
      return;
  }
}

function devSetupInput(kernel: DevKernel, options: DevSetupOptions): DevSetupInput {
  return {
    worktree: kernel.worktree,
    recipe: kernel.config.recipe,
    output: kernel.output,
    commands: kernel.commands,
    registryDir: kernel.registryDir,
    storage: kernel.config.storage,
    assertLifecycleAdmission: kernel.host?.assertLifecycleAdmission,
    runtimeDir: runtimeDirForTarget(kernel.config, kernel.worktree.currentWorktree),
    ports: kernel.ports,
    runFiles: kernel.config.runFiles ?? [],
    runFilesInputs: kernel.config.runFilesInputs,
    setup: kernel.config.setup,
    signal: kernel.config.signal,
    options: {
      force: options.force,
      resetPorts: options.resetPorts,
      fromFinalize: options.fromFinalize,
      preparationToken: options.preparationToken,
      beforeStart: options.beforeStart,
      verbose: options.verbose,
    },
  };
}

/** The ports of a worktree, read from its registry entry. */
function portsLookup(kernel: DevKernel): PortsLookup {
  return (worktree) => storedPortsOf(kernel.worktree.mainWorktree, kernel.registryDir, worktree);
}

async function printStatus(kernel: DevKernel): Promise<void> {
  const { worktree, registryDir } = kernel;
  const cwd = worktree.currentWorktree;
  const entry = findOwnEntry(worktree.mainWorktree, registryDir, cwd);
  if (!entry || !Object.values(entry.pids).some(isProcessAlive)) {
    kernel.output.text(
      entry?.cleanupPending === true
        ? "Dev-server status: cleanup pending."
        : "Dev-server status: DOWN.",
    );
    return;
  }
  kernel.output.text("Dev-server status: UP.");
  const expiresAt = findDevServerRunState(worktree.mainWorktree, registryDir, entry)?.expiresAt;
  await printStartSummary(
    kernel.config,
    resolveCurrentWorkspace(worktree.mainWorktree, registryDir, worktree.currentWorktree),
    resolveServers(kernel.config.servers, {
      name: entry.name,
      cwd,
      ports: portsLookup(kernel)(cwd),
    }),
    entry.pids,
    portsLookup(kernel)(cwd),
    expiresAt,
  );
}

function callbackServersOf(config: DevServerConfig): CallbackServer[] {
  return config.servers.filter((s): s is CallbackServer => s.kind === "callback");
}

interface StartState {
  spawnPids: Record<string, number>;
  startedCallbacks: CallbackServer[];
}

interface StartOptions {
  evict: boolean;
  restart: boolean;
}

async function start(kernel: DevKernel, options: StartOptions): Promise<void> {
  const prepared = await runStartChecks(kernel, options);
  if (!prepared) return;
  const { workspace, ctx, servers } = prepared;

  const state: StartState = { spawnPids: Object.create(null), startedCallbacks: [] };
  await spawnWithRollback(kernel, workspace, ctx, state, servers, prepared.owner);
}

/**
 * Foreground start: hold the terminal and tail logs until CTRL+C, then stop cleanly. Signal
 * handlers are installed before starting so an interrupt during startup rolls back; after a
 * successful start they switch to the local stop sequence.
 */
async function runForeground(kernel: DevKernel, options: StartOptions): Promise<void> {
  const { config, worktree, registryDir } = kernel;
  const { mainWorktree } = worktree;
  const controller = new AbortController();
  config.signal =
    config.signal === undefined
      ? controller.signal
      : AbortSignal.any([config.signal, controller.signal]);
  if (!options.restart) {
    const running = findOwnLiveEntry(mainWorktree, registryDir, worktree.currentWorktree);
    if (running) return attachForeground(config, running);
  }

  const state: StartState = { spawnPids: Object.create(null), startedCallbacks: [] };
  let started = false;
  let shuttingDown = false;

  const onSignal = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (started) {
      void shutdownForeground(kernel);
    } else {
      controller.abort();
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  let prepared: PreparedStart | undefined;
  try {
    prepared = await runStartChecks(kernel, options);
    if (!prepared) process.exit(0);
    const { workspace, ctx, servers } = prepared;
    const streamLogs = (): void =>
      tailLogs(config, workspace.worktree, state.spawnPids, { fromStart: true });
    await spawnWithRollback(kernel, workspace, ctx, state, servers, prepared.owner, streamLogs);
    ctx.signal?.throwIfAborted();
  } catch (error) {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (shuttingDown) {
      kernel.output.diagnostic(errorMessage(error));
      process.exit(130);
    }
    throw error;
  }
  started = true;
  watchForExternalStop(Object.values(state.spawnPids), () => {
    if (shuttingDown) return;
    shuttingDown = true;
    kernel.output.text(`\nDev-server stopped externally (e.g. \`${devCmd("down")}\`). Exiting.`);
    process.exit(0);
  });
  await new Promise<never>(() => {});
}

function findOwnLiveEntry(
  mainWorktree: string,
  registryDir: string,
  cwd: string,
): DevServerEntry | undefined {
  const entry = findOwnEntry(mainWorktree, registryDir, cwd);
  assertNoPendingCleanup(mainWorktree, registryDir, cwd);
  if (!entry) return;
  return hasLiveSpawnPids(entry) ? entry : undefined;
}

/**
 * Attach to a dev-server already running in this worktree: replay the recent log, follow it live,
 * and exit when it stops. CTRL+C only detaches — this session does not own the server.
 */
async function attachForeground(config: RuntimeDevConfig, entry: DevServerEntry): Promise<void> {
  const pidList = Object.entries(entry.pids)
    .map(([name, pid]) => `${name}=${pid}`)
    .join(", ");
  config.output.text(
    `Attaching to the dev-server in this worktree (workspace ${entry.name}, pids: ${pidList}).`,
  );
  config.output.text("Showing live logs. Press CTRL+C to detach — the dev-server keeps running.");

  let detaching = false;
  const onSignal = (): void => {
    if (detaching) return;
    detaching = true;
    config.output.text(
      `\nDetached. The dev-server is still running (\`${devCmd("down")}\` to stop it).`,
    );
    process.exit(0);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  tailLogs(config, entry.worktree, entry.pids, { replayLines: LOG_TAIL_LINES });
  watchForExternalStop(Object.values(entry.pids).filter(isProcessAlive), () => {
    if (detaching) return;
    detaching = true;
    config.output.text(`\nDev-server stopped externally (e.g. \`${devCmd("down")}\`). Exiting.`);
    process.exit(0);
  });
  await new Promise<never>(() => {});
}

async function shutdownForeground(kernel: DevKernel): Promise<void> {
  kernel.output.text("\nStopping dev servers...");
  try {
    await stopLocal(kernel);
    kernel.output.text("Stopped.");
    process.exit(0);
  } catch (error) {
    kernel.output.diagnostic(errorMessage(error));
    process.exit(1);
  }
}

interface PreparedStart {
  owner: StartupOwner;
  workspace: ResolvedWorkspace;
  ctx: ServerContext;
  servers: ResolvedServerDescriptor[];
}

/** Claims the worktree before setup, restart, eviction or stale-port cleanup can run. */
async function runStartChecks(
  kernel: DevKernel,
  options: StartOptions,
): Promise<PreparedStart | undefined> {
  const { mainWorktree, currentWorktree } = kernel.worktree;
  if (!options.restart && (await handleAlreadyRunning(kernel, currentWorktree, false))) return;
  const settings = kernel.config.resolveStartSettings?.();
  if (settings) {
    kernel.config.maxConcurrentDevServers = settings.maxConcurrentDevServers;
    kernel.config.maxDurationMinutes = settings.maxDurationMinutes;
  }
  validateStartConfig(kernel.config);
  await admitDevWorkspace(
    devSetupInput(kernel, {
      force: false,
      resetPorts: false,
      fromFinalize: false,
      beforeStart: true,
    }),
  );
  const owner = await claimStartup(
    mainWorktree,
    kernel.registryDir,
    currentWorktree,
    kernel.host?.assertLifecycleAdmission,
  );
  let prepared: PreparedStart | undefined;
  try {
    prepared = await prepareStart(kernel, options, owner);
    return prepared;
  } finally {
    if (!prepared) await releaseStartup(mainWorktree, kernel.registryDir, owner);
  }
}

async function prepareStart(
  kernel: DevKernel,
  { evict, restart }: StartOptions,
  owner: StartupOwner,
): Promise<PreparedStart | undefined> {
  const { mainWorktree, currentWorktree } = kernel.worktree;
  assertNoPendingCleanup(mainWorktree, kernel.registryDir, currentWorktree);
  if (await handleAlreadyRunning(kernel, currentWorktree, restart)) return;
  const { workspace, ports } = await runDevSetup(
    devSetupInput(kernel, {
      force: false,
      resetPorts: false,
      fromFinalize: false,
      beforeStart: true,
    }),
  );
  const ctx: ServerContext = {
    name: workspace.name,
    cwd: workspace.worktree,
    ports,
    signal: kernel.config.signal,
  };
  ctx.signal?.throwIfAborted();
  await enforceCap(kernel, evict);
  await checkNoLocalRegistryConflict(mainWorktree, kernel.registryDir, ctx.cwd);
  const servers = resolveServers(kernel.config.servers, ctx);
  const pins = workspace.main === true ? (kernel.ports?.mainWorktree ?? {}) : {};
  await checkPortsFree(servers, ctx.cwd, pins, kernel.output);
  return { workspace, ctx, servers, owner };
}

/**
 * Spawn the resolved descriptors and await readiness, rolling back on failure or cancellation.
 */
async function spawnWithRollback(
  kernel: DevKernel,
  workspace: ResolvedWorkspace,
  ctx: ServerContext,
  state: StartState,
  servers: ResolvedServerDescriptor[],
  owner: StartupOwner,
  onSpawned?: () => void,
): Promise<void> {
  const { config } = kernel;
  const entry: DevServerEntry = {
    name: workspace.name,
    worktree: workspace.worktree,
    pids: state.spawnPids,
    startedAt: new Date().toISOString(),
    instanceId: owner.id,
    ...(workspace.main ? { main: true } : {}),
  };
  try {
    await spawnAndAwait(config, ctx, state, servers, onSpawned);
    ctx.signal?.throwIfAborted();
    const expiresAt =
      config.maxDurationMinutes === undefined
        ? undefined
        : new Date(Date.now() + config.maxDurationMinutes * 60_000).toISOString();
    await registerDevServer(
      kernel.worktree.mainWorktree,
      kernel.registryDir,
      entry,
      owner,
      expiresAt,
    );
    ctx.signal?.throwIfAborted();
    await launchMaxDurationWatchdog(kernel, entry, owner.id, expiresAt);
    ctx.signal?.throwIfAborted();
    await printStartSummary(config, workspace, servers, state.spawnPids, ctx.ports, expiresAt);
    ctx.signal?.throwIfAborted();
  } catch (err) {
    try {
      await rollbackStart(kernel, entry, state.startedCallbacks, ctx, owner);
    } catch (cleanupError) {
      throw new AggregateError(
        [err, cleanupError],
        `${errorMessage(err)}; ${errorMessage(cleanupError)}`,
      );
    }
    ctx.signal?.throwIfAborted();
    if (err instanceof StartupError) {
      // The foreground (onSpawned set) already streamed the log live, so skip the redundant tail.
      handleStartupFailure(err, { includeTail: onSpawned === undefined, output: config.output });
      throw new WorkspaceError(`${err.label}: ${err.reason}`, { cause: err });
    }
    throw err;
  } finally {
    await releaseStartup(kernel.worktree.mainWorktree, kernel.registryDir, owner);
  }
}

function validateStartConfig(config: DevServerConfig): void {
  if (config.maxDurationMinutes !== undefined) {
    if (
      typeof config.maxDurationMinutes !== "number" ||
      !Number.isInteger(config.maxDurationMinutes) ||
      config.maxDurationMinutes < 1 ||
      config.maxDurationMinutes > MAX_DEV_DURATION_MINUTES
    ) {
      throw new ConfigError(
        `devServer.maxDurationMinutes must be an integer from 1 to ${MAX_DEV_DURATION_MINUTES}.`,
      );
    }
    if (config.recipe.kind !== "manifest" && callbackServersOf(config).length > 0) {
      throw new ConfigError(
        "devServer.maxDurationMinutes with callback servers requires a manifest recipe so the watchdog can reload stop hooks.",
      );
    }
  }
  for (const server of config.servers) {
    if (server.kind !== "spawn") continue;
    if (RESERVED_SPAWN_LOG_NAMES.has(server.name.toLowerCase())) {
      throw new ConfigError(
        `Server "${server.name}" collides with a kernel-owned log name (${SETUP_LOG_NAME}, ${WATCHDOG_LOG_NAME}).`,
      );
    }
  }
}

async function launchMaxDurationWatchdog(
  kernel: DevKernel,
  entry: DevServerEntry,
  instanceId: string,
  expiresAt: string | undefined,
): Promise<void> {
  const verifyOwnership = (): void => {
    if (kernel.config.storage)
      assertRuntimeOwnership(resolveWorkspaceStorage(kernel.config.storage, entry.worktree));
  };
  verifyOwnership();
  const log = watchdogLogPath(runtimeDirForTarget(kernel.config, entry.worktree));
  if (expiresAt === undefined) {
    removeWatchdogLog(log);
    return;
  }
  const invocation = installedCliCommand(kernel.invocation, [
    "dev",
    "__expire",
    "--instance",
    instanceId,
    "--ack-fd",
    "3",
  ]);
  const fd = openWatchdogLog(log, verifyOwnership);
  let child: ChildProcess;
  try {
    child = spawn(invocation.executable, invocation.args, {
      detached: true,
      stdio: ["ignore", fd, fd, "pipe"],
      cwd: entry.worktree,
      env: kernel.env,
    });
  } catch (cause) {
    throw new WorkspaceError("Could not launch the maximum-duration watchdog.", { cause });
  } finally {
    closeSync(fd);
  }
  await awaitWatchdogReady(child, kernel.config.signal);
}

function removeWatchdogLog(log: string): void {
  const existing = lstatSync(log, { throwIfNoEntry: false });
  if (existing === undefined) return;
  if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)
    throw new WorkspaceError(`Conflicting runtime log destination: ${log}.`);
  rmSync(log, { force: true });
}

function openWatchdogLog(log: string, verifyOwnership: () => void): number {
  mkdirSync(dirname(log), { recursive: true });
  const existing = lstatSync(log, { throwIfNoEntry: false });
  if (
    existing !== undefined &&
    (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)
  )
    throw new WorkspaceError(`Conflicting runtime log destination: ${log}.`);
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = openSync(log, flags, 0o666);
  } catch (cause) {
    throw new WorkspaceError(`Conflicting runtime log destination: ${log}.`, { cause });
  }
  try {
    verifyOwnership();
    const fdStat = fstatSync(fd);
    const pathStat = lstatSync(log);
    if (
      !fdStat.isFile() ||
      fdStat.nlink !== 1 ||
      !pathStat.isFile() ||
      pathStat.isSymbolicLink() ||
      fdStat.dev !== pathStat.dev ||
      fdStat.ino !== pathStat.ino
    )
      throw new WorkspaceError(`Conflicting runtime log destination: ${log}.`);
    ftruncateSync(fd, 0);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function awaitWatchdogReady(child: ChildProcess, signal?: AbortSignal): Promise<void> {
  const pipe = child.stdio[3];
  const ackStream = pipe instanceof Readable ? pipe : undefined;
  return new Promise<void>((resolveReady, rejectReady) => {
    let settled = false;
    let buffer = "";
    const cleanup = (): void => {
      clearTimeout(timer);
      child.off("error", onError);
      child.off("exit", onExit);
      ackStream?.off("data", onData);
      ackStream?.off("end", onEnd);
      ackStream?.off("close", onEnd);
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown, killChild = false): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (killChild && child.pid !== undefined) killProcessGroup(child.pid, "SIGKILL");
      if (ackStream) {
        ackStream.on("error", () => {});
        ackStream.destroy();
      }
      child.unref();
      rejectReady(error);
    };
    const succeed = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (ackStream) {
        ackStream.on("error", () => {});
        ackStream.destroy();
      }
      child.unref();
      resolveReady();
    };
    const onError = (cause: Error): void =>
      fail(new WorkspaceError("Could not launch the maximum-duration watchdog.", { cause }));
    const onExit = (code: number | null, exitSignal: NodeJS.Signals | null): void => {
      const detail =
        exitSignal !== null ? `signal ${exitSignal}` : `exit code ${code ?? "unknown"}`;
      fail(
        new WorkspaceError(
          `The maximum-duration watchdog exited before attaching to the run (${detail}).`,
        ),
      );
    };
    const onEnd = (): void =>
      fail(new WorkspaceError("The maximum-duration watchdog exited before attaching to the run."));
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      if (buffer.includes(WATCHDOG_READY_MESSAGE)) succeed();
    };
    const onAbort = (): void => fail(signal?.reason ?? new Error("Dev operation cancelled."), true);
    const timer = setTimeout(() => {
      fail(
        new WorkspaceError("Timed out waiting for the maximum-duration watchdog to start."),
        true,
      );
    }, WATCHDOG_ACK_TIMEOUT_MS);

    if (!ackStream) {
      fail(
        new WorkspaceError("Could not open the maximum-duration watchdog acknowledgment pipe."),
        true,
      );
      return;
    }
    child.once("error", onError);
    child.once("exit", onExit);
    ackStream.on("data", onData);
    ackStream.once("end", onEnd);
    ackStream.once("close", onEnd);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Wraps an error thrown by a callback server's `start()` into a {@link StartupError}, so a failing
 * callback (e.g. `docker compose up -d`) gets the same clean rollback-and-report path as a spawn
 * server instead of surfacing as a raw unhandled-rejection stack trace.
 */
export function toCallbackStartupError(name: string, err: unknown): StartupError {
  if (err instanceof StartupError) return err;
  return new StartupError(name, err instanceof Error ? err.message : String(err));
}

async function spawnAndAwait(
  config: RuntimeDevConfig,
  ctx: ServerContext,
  state: StartState,
  servers: ResolvedServerDescriptor[],
  onSpawned?: () => void,
): Promise<void> {
  for (const server of servers) {
    ctx.signal?.throwIfAborted();
    config.output.text(`Starting ${server.name} dev server...`);
    if (server.kind === "spawn") {
      if (config.storage) assertRuntimeOwnership(resolveWorkspaceStorage(config.storage, ctx.cwd));
      state.spawnPids[server.name] = await spawnServer(
        server,
        runtimeDirForTarget(config, ctx.cwd),
      );
    } else {
      try {
        await server.start(ctx);
      } catch (err) {
        ctx.signal?.throwIfAborted();
        throw toCallbackStartupError(server.name, err);
      }
      state.startedCallbacks.push(server);
    }
  }
  onSpawned?.();

  ctx.signal?.throwIfAborted();
  const spawnEntries = servers.filter((s): s is ResolvedSpawnServer => s.kind === "spawn");
  const pollables: PollableServer[] = spawnEntries.map((s) => ({
    name: s.name,
    logFile: logFileFor(runtimeDirForTarget(config, ctx.cwd), s.name),
    detectReady: s.detectReady,
    detectError: s.detectError,
  }));
  const pollPids = spawnEntries.map((s) => state.spawnPids[s.name]);
  await awaitAllReady(pollables, pollPids, { signal: ctx.signal });
}

async function printStartSummary(
  config: RuntimeDevConfig,
  workspace: ResolvedWorkspace,
  servers: ResolvedServerDescriptor[],
  spawnPids: Record<string, number>,
  ports: Record<string, number>,
  expiresAt?: string,
): Promise<void> {
  const summaryServers = servers.map((server) => {
    if (server.kind === "spawn") {
      return {
        server,
        port: server.port,
        pid: spawnPids[server.name],
        logFile: logFileFor(runtimeDirForTarget(config, workspace.worktree), server.name),
      };
    }
    return { server };
  });
  if (config.formatSummary) {
    config.output.text(
      await config.formatSummary({
        workspace,
        servers: summaryServers,
        ports,
        signal: config.signal,
      }),
    );
  } else {
    defaultPrintSummary(
      workspace,
      summaryServers,
      runtimeDirForTarget(config, workspace.worktree),
      config.output,
    );
  }
  if (expiresAt !== undefined)
    config.output.text(`Maximum duration: stops automatically at ${expiresAt}.`);
}

// `fromStart` follows from the first byte (fresh start); `replayLines` prints the last N lines of
// an existing log before following (attaching to a running server).
type TailMode = { fromStart: true } | { replayLines: number };

function tailLogs(
  config: RuntimeDevConfig,
  cwd: string,
  spawnPids: Record<string, number>,
  mode: TailMode,
): void {
  const names = Object.keys(spawnPids);
  const prefixed = names.length > 1;
  for (const name of names) {
    const path = logFileFor(runtimeDirForTarget(config, cwd), name);
    const prefix = prefixed ? `[${name}] ` : "";
    const offset =
      "fromStart" in mode ? 0 : replayTail(path, prefix, mode.replayLines, config.output.write);
    followLogFile(path, prefix, offset, config.output.write);
  }
}

/**
 * Poll the foreground's own spawn PIDs; when none remain alive, the servers were stopped from
 * outside this process (`dev down`, `down --all`, eviction, or a manual kill). Fires `onStopped`
 * once so the foreground can exit instead of hanging on dead servers.
 */
export function watchForExternalStop(
  pids: number[],
  onStopped: () => void,
  isAlive: (pid: number) => boolean = isProcessAlive,
  intervalMs: number = LIVENESS_POLL_MS,
): NodeJS.Timeout | undefined {
  if (pids.length === 0) return;
  const timer = setInterval(() => {
    if (pids.some(isAlive)) return;
    clearInterval(timer);
    onStopped();
  }, intervalMs);
  return timer;
}

async function rollbackStart(
  kernel: DevKernel,
  entry: DevServerEntry,
  callbacks: CallbackServer[],
  ctx: ServerContext,
  owner: StartupOwner,
): Promise<void> {
  const claimed = await claimDevServerStop(
    kernel.worktree.mainWorktree,
    kernel.registryDir,
    ctx.cwd,
    { rollback: entry, startupOwner: owner },
  );
  if (claimed.kind === "none")
    throw new WorkspaceError(`Startup rollback identity changed for ${ctx.cwd}.`);
  if (claimed.kind === "busy") throw devServerStopInProgressError(ctx.cwd);
  try {
    kernel.output.diagnostic("\nStopping dev servers...");
    await stopOwnedServices(kernel, claimed.entry, callbacks, {
      ...ctx,
      signal: new AbortController().signal,
    });
    await completeDevServerCleanup(
      kernel.worktree.mainWorktree,
      kernel.registryDir,
      ctx.cwd,
      claimed.entry.startedAt,
      claimed.entry.instanceId,
      claimed.claim,
    );
  } catch (error) {
    await releaseDevServerStopClaim(
      kernel.worktree.mainWorktree,
      kernel.registryDir,
      claimed.claim,
    );
    throw error;
  }
}

async function stopOwnedServices(
  kernel: DevKernel,
  entry: DevServerEntry,
  callbacks: CallbackServer[],
  ctx: ServerContext,
): Promise<void> {
  const failures: unknown[] = [];
  for (const [name, pid] of Object.entries(entry.pids).reverse()) {
    if (!isProcessAlive(pid)) continue;
    kernel.output.text(`Stopping ${name} (PID ${pid})...`);
    try {
      await stopProcessGroup(pid);
    } catch (error) {
      failures.push(error);
    }
  }
  for (const server of [...callbacks].reverse()) {
    kernel.output.text(`Stopping ${server.name}...`);
    try {
      await server.stop(ctx);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(
      failures,
      `Cleanup pending for ${entry.worktree}: ${failures.map(errorMessage).join("; ")}`,
    );
}

/**
 * If a dev-server is already running in this worktree, either stop it (when `restart`) so the
 * normal start path can proceed, or print a friendly notice and return `true` to short-circuit.
 * Returns `true` when the caller should exit cleanly without starting.
 */
async function handleAlreadyRunning(
  kernel: DevKernel,
  cwd: string,
  restart: boolean,
): Promise<boolean> {
  const entry = findOwnLiveEntry(kernel.worktree.mainWorktree, kernel.registryDir, cwd);
  if (!entry) return false;
  const livePids = Object.entries(entry.pids).filter(([, pid]) => isProcessAlive(pid));

  if (restart) {
    kernel.output.text("Restarting dev-server in this worktree...");
    await stopLocal(kernel);
    return false;
  }

  const pidList = livePids.map(([name, pid]) => `${name}=${pid}`).join(", ");
  kernel.output.text(
    `dev-server already running for this worktree (workspace ${entry.name}, pids: ${pidList}).`,
  );
  kernel.output.text(
    `Run \`${devCmd("down")}\` to stop it, or re-run with \`--restart\` to restart.`,
  );
  return true;
}

// TOCTOU: the cap check and the subsequent register are not atomic. Two concurrent `dev up --evict`
// from different worktrees can both pass the cap check and both register, exceeding the limit by
// one. Accepted: the race window is narrow and the consequence is bounded (one extra dev-server).
async function enforceCap(kernel: DevKernel, evict: boolean): Promise<void> {
  const { config, registryDir } = kernel;
  const { mainWorktree } = kernel.worktree;
  const limit = config.maxConcurrentDevServers;
  if (limit === undefined || limit === 0) return;
  const active = liveDevServers(await pruneAndPersist(mainWorktree, registryDir));
  if (active.length < limit) return;

  if (!evict) {
    printActiveServers(active, kernel.output, readDevServerStates(mainWorktree, registryDir));
    throw new WorkspaceError(
      `dev-server cap reached (${active.length}/${limit}). Run \`${devCmd("down")}\` in another worktree, or re-run with --evict.`,
    );
  }

  const toEvict = active.length - limit + 1;
  kernel.output.text(`Evicting ${toEvict} dev-server(s) to make room (cap ${limit}).`);
  const evicted = await evictOldest({
    mainWorktree,
    registryDir,
    stopTarget: (target) => dispatchStop(kernel, target),
    count: toEvict,
    output: kernel.output,
  });
  for (const entry of evicted) {
    const branch = getWorktreeBranch(entry.worktree) ?? "(detached)";
    kernel.output.text(
      `Evicted workspace ${entry.name} (branch=${branch}, startedAt=${entry.startedAt}).`,
    );
  }
}

/** `pins`: the main worktree's pinned ports, by name; empty in a linked workspace. */
async function checkPortsFree(
  servers: ResolvedServerDescriptor[],
  cwd: string,
  pins: Record<string, number>,
  output: WorkspaceOutput,
): Promise<void> {
  const conflicts = await detectPortConflicts(servers, canonicalCwd(cwd));
  const foreign = conflicts.filter(
    (c): c is Extract<PortConflict, { kind: "foreign" }> => c.kind === "foreign",
  );
  if (foreign.length > 0) {
    throw new WorkspaceError(foreign.map((c) => foreignHolderMessage(c, pins)).join("\n"));
  }
  const ours = conflicts.filter(
    (c): c is Extract<PortConflict, { kind: "ours" }> => c.kind === "ours",
  );
  if (ours.length === 0) return;
  for (const c of ours) {
    output.diagnostic(
      `Stale ${c.server.name} dev-server detected on port ${c.server.port} (PID ${c.holder.pid}: ${c.holder.cmd}). Cleaning up...`,
    );
    if (c.holder.pgid === undefined) {
      throw new WorkspaceError(`Cannot kill: pgid unknown for PID ${c.holder.pid}.`);
    }
    await stopProcessGroup(c.holder.pgid);
  }
  const stillBusy = await waitForPortsFree(
    ours.map((c) => c.server.port),
    2000,
  );
  if (stillBusy.length > 0) {
    throw new WorkspaceError(`Ports ${stillBusy.join(", ")} still in use after cleanup attempt.`);
  }
}

function foreignHolderMessage(
  conflict: Extract<PortConflict, { kind: "foreign" }>,
  pins: Record<string, number>,
): string {
  const { server, holder } = conflict;
  const label = `Port ${server.port} (${server.name})`;
  if (server.portName !== undefined && pins[server.portName] === server.port) {
    return (
      `Error: ${label} is pinned by the \`mainWorktree\` of "${server.portName}" in ` +
      `\`ports.declare\` and held by ${describeHolder(holder)}. Free it, or change that pin.`
    );
  }
  const info = holder ? ` (${describeHolder(holder)})` : "";
  const hint =
    server.portName === undefined
      ? ""
      : ` Free it, or move this workspace's ports with \`${devCmd("setup --reset-ports")}\`.`;
  return `Error: ${label} is already in use${info}.${hint}`;
}

function describeHolder(holder: PortHolder | undefined): string {
  if (!holder) return "another process";
  return `PID ${holder.pid}: ${holder.cmd}${holder.cwd ? `, cwd ${holder.cwd}` : ""}`;
}

async function checkNoLocalRegistryConflict(
  mainWorktree: string,
  registryDir: string,
  cwd: string,
): Promise<void> {
  assertNoPendingCleanup(mainWorktree, registryDir, cwd);
  const entry = findOwnEntry(mainWorktree, registryDir, cwd);
  if (!entry) return;
  for (const [name, pid] of Object.entries(entry.pids)) {
    if (isProcessAlive(pid)) {
      throw new WorkspaceError(`${name} is already running (PID ${pid}).`);
    }
  }
  // Stale entry — drop it so registration overwrites cleanly.
  await completeDevServerCleanup(mainWorktree, registryDir, cwd, entry.startedAt, entry.instanceId);
}

async function stopLocal(kernel: DevKernel, retainCleanup = false): Promise<void> {
  const { mainWorktree, currentWorktree } = kernel.worktree;
  const claimed = await claimDevServerStop(mainWorktree, kernel.registryDir, currentWorktree);
  if (claimed.kind === "none") {
    kernel.output.text("No dev-server running in this worktree.");
    const ports = portsLookup(kernel)(currentWorktree);
    await sweepStalePorts(sweepTargets(kernel.config, ports), currentWorktree);
    return;
  }
  if (claimed.kind === "busy") throw devServerStopInProgressError(currentWorktree);
  await stopMarkedRun(kernel, claimed.entry, claimed.claim, retainCleanup);
}

/** Stops a run owned by `claim`. Releases the stop claim on failure or `--retain-cleanup`. */
async function stopMarkedRun(
  kernel: DevKernel,
  entry: DevServerEntry,
  claim: DevServerStopClaim,
  retainCleanup = false,
): Promise<void> {
  const ports = portsLookup(kernel)(entry.worktree);
  const ctx: ServerContext = {
    name: entry.name,
    cwd: entry.worktree,
    ports,
    signal: kernel.config.signal,
  };
  try {
    await stopOwnedServices(kernel, entry, callbackServersOf(kernel.config), ctx);
    await sweepStalePorts(sweepTargets(kernel.config, ports), ctx.cwd);
    if (retainCleanup) {
      await releaseDevServerStopClaim(kernel.worktree.mainWorktree, kernel.registryDir, claim);
      return;
    }
    await completeDevServerCleanup(
      kernel.worktree.mainWorktree,
      kernel.registryDir,
      ctx.cwd,
      entry.startedAt,
      entry.instanceId,
      claim,
    );
  } catch (error) {
    await releaseDevServerStopClaim(kernel.worktree.mainWorktree, kernel.registryDir, claim);
    throw error;
  }
}

function sweepTargets(config: DevServerConfig, ports: Record<string, number>): SweepPort[] {
  return config.servers.flatMap((server) => {
    if (server.kind !== "spawn") return [];
    const port = typeof server.port === "string" ? ports[server.port] : server.port;
    return port === undefined ? [] : [{ name: server.name, port }];
  });
}

/** Detached watchdog of one run: stops it at its deadline, as `dev down` would. */
async function expireAtDeadline(
  kernel: DevKernel,
  instanceId: string,
  ackFd?: number,
): Promise<void> {
  const { mainWorktree, currentWorktree } = kernel.worktree;
  const run = findOwnEntry(mainWorktree, kernel.registryDir, currentWorktree);
  if (run?.instanceId !== instanceId) return;
  const expiresAt = findDevServerRunState(mainWorktree, kernel.registryDir, run)?.expiresAt;
  if (expiresAt === undefined) return;
  if (ackFd !== undefined) acknowledgeWatchdog(ackFd);
  const claimed = await claimAtDeadline(kernel, run, instanceId, Date.parse(expiresAt));
  if (!claimed) return;
  kernel.output.text(`Maximum duration reached (${expiresAt}). Stopping dev servers...`);
  await stopMarkedRun(kernel, claimed.entry, claimed.claim);
}

function acknowledgeWatchdog(ackFd: number): void {
  try {
    writeSync(ackFd, WATCHDOG_READY_MESSAGE);
  } finally {
    closeSync(ackFd);
  }
}

/** Polls without reading any file. Undefined when the run ended or its stop has another owner. */
async function claimAtDeadline(
  kernel: DevKernel,
  run: DevServerEntry,
  instanceId: string,
  deadline: number,
): Promise<{ entry: DevServerEntry; claim: DevServerStopClaim } | undefined> {
  const pids = Object.values(run.pids);
  while (pids.some(isProcessAlive)) {
    if (Date.now() >= deadline) {
      try {
        const result = await claimDevServerStop(
          kernel.worktree.mainWorktree,
          kernel.registryDir,
          run.worktree,
          { instanceId },
        );
        return result.kind === "claimed" ? result : undefined;
      } catch (error) {
        kernel.output.diagnostic(errorMessage(error));
      }
    }
    await delay(LIVENESS_POLL_MS, undefined, { signal: kernel.config.signal });
  }
}

function dispatchStop(kernel: DevKernel, target: DevServerEntry): Promise<void> {
  return stopTarget({
    operation: kernel,
    mainWorktree: kernel.worktree.mainWorktree,
    registryDir: kernel.registryDir,
    target,
    signal: kernel.config.signal,
    local: {
      worktree: kernel.worktree.currentWorktree,
      recipe: kernel.config.recipe,
      stop: () => stopLocal(kernel),
    },
  });
}

function defaultPrintSummary(
  workspace: ResolvedWorkspace,
  servers: DevServerSummaryContext["servers"],
  runtimeDir: string,
  output: WorkspaceOutput,
): void {
  output.text("\nDev servers started!");
  output.text(`  Workspace: ${workspace.name}`);
  for (const { server, port, pid } of servers) {
    if (server.kind !== "spawn") {
      output.text(`  ${server.name}: ready`);
      continue;
    }
    const target = port === undefined ? `PID ${pid}` : `http://localhost:${port}/  (PID ${pid})`;
    output.text(`  ${server.name}: ${target}`);
    output.text(`    log: ${logFileFor(runtimeDir, server.name)}`);
  }
  output.text("");
}

async function spawnServer(server: ResolvedSpawnServer, runtimeDir: string): Promise<number> {
  const logFile = logFileFor(runtimeDir, server.name);
  mkdirSync(dirname(logFile), { recursive: true });
  const logFd = openSync(logFile, "w");
  const child = spawn(server.exec.command, server.exec.args, {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    cwd: server.exec.cwd,
    env: server.exec.env,
  });
  closeSync(logFd);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", () =>
      reject(new StartupError(server.name, "process launch failed", logFile)),
    );
  });
  if (child.pid === undefined)
    throw new StartupError(server.name, "process launch failed", logFile);
  child.unref();
  return child.pid;
}
