import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseDevArgs } from "../../src/cli.js";
import { runDevServer } from "../../src/dev-server.js";
import { type DevServerEntry, readDevServers } from "../../src/dev-servers-registry.js";
import { resolveWorkspaceStorage } from "../../src/storage.js";
import type { ServerContext } from "../../src/server-descriptor.js";
import type { StartupOwners } from "../../src/startup-registry.js";
import {
  cliExecutable,
  alignfirstBin,
  createFixtureRepo,
  cleanupFixture,
  joinFixtureFinalizers,
  recordDevActivity,
  installResourceRecipe,
  resourceEvents,
  type FixtureRepo,
  fixtureRegistryDir,
  PORT_BLOCKS,
  readWorkspaces,
  runCli,
  runDev,
} from "./fixture.js";

const TIMEOUT_MS = 60_000;
const ENV = { E2E_CALLBACK_LIFECYCLE: "1" };
const fixtures: FixtureRepo[] = [];
const children: RunningChild[] = [];
const barriers: string[] = [];

interface Target {
  fx: FixtureRepo;
  root: string;
  nested: string;
  ctx: ServerContext;
}

interface CallbackEvent extends Omit<ServerContext, "name"> {
  name?: string;
  event: string;
  label?: string;
}

interface SpawnEvent {
  pid: number;
  cwd: string;
}

interface RunningChild {
  child: ChildProcess;
  output: string;
  closed: boolean;
}

afterEach(async () => {
  const failures: unknown[] = [];
  for (const barrier of barriers.splice(0)) {
    try {
      writeFileSync(barrier, "release\n");
    } catch (error) {
      failures.push(error);
    }
  }
  const ownedChildren = children.splice(0);
  for (const running of ownedChildren) {
    try {
      if (
        !running.closed &&
        running.child.exitCode === null &&
        running.child.signalCode === null &&
        !running.child.killed
      )
        running.child.kill("SIGTERM");
      await waitUntil(() => running.closed, "foreground cleanup");
    } catch (err) {
      failures.push(err);
      running.child.kill("SIGKILL");
      try {
        await waitUntil(() => running.closed, "forced foreground cleanup");
      } catch (killError) {
        failures.push(killError);
      }
    }
  }
  for (const fx of fixtures.splice(0)) {
    try {
      if (ownedChildren.some((running) => !running.closed)) {
        await joinFixtureFinalizers(fx);
        throw new Error(`Foreground ownership unresolved; retained ${fx.root}`);
      }
      await cleanupFixture(fx);
    } catch (error) {
      failures.push(error);
    }
  }
  expect(failures).toEqual([]);
});

describe("registered callback identity (e2e)", () => {
  it(
    "starts, reports, attaches and stops from nested cwd with companion runtime",
    async () => {
      const target = prepareTarget(true, true, true);
      const { fx, root, nested, ctx } = target;
      const file = join(root, "alignfirst.json");
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      manifest.devServer.maxConcurrentDevServers = { env: "E2E_DEV_LIMIT", default: 0 };
      writeFileSync(file, JSON.stringify(manifest));
      const started = runDev(root, ["up"], ENV, nested);
      expect(started.status, started.stderr).toBe(0);
      expect(started.stdout).toContain(ctx.name);
      const runtime = resolveWorkspaceStorage(
        { in: "companion", mainWorktree: fx.repo, companionDir: join(fx.root, "companion") },
        root,
      ).runtimeDir;
      const log = join(runtime, "logs", "ready.log");
      expect(started.stdout).toContain(log);
      expect(readFileSync(log, "utf-8")).toContain("FIXTURE_READY");
      expect(existsSync(join(nested, ".data"))).toBe(false);
      expect(spawns(fx).map((event) => event.cwd)).toEqual([root]);
      expect(devEntries(fx)[0]).toMatchObject({ name: ctx.name, worktree: root });
      expect(callbacks(fx).filter((event) => event.event === "start")).toEqual([
        { event: "start", ...ctx, label: "docker" },
        { event: "start", ...ctx, label: "cache" },
      ]);
      expect(callbacks(fx)).toContainEqual({
        event: "legacyStart",
        name: ctx.name,
        cwd: root,
        ports: ctx.ports,
      });
      const status = runDev(root, ["status"], ENV, nested);
      expect(status.status, status.stderr).toBe(0);
      expect(status.stdout).toContain(log);
      const noop = runDev(root, ["up"], { ...ENV, E2E_DEV_LIMIT: "invalid" }, nested);
      expect(noop.status, noop.stderr).toBe(0);
      expect(spawns(fx)).toHaveLength(1);

      const attached = foreground(target, { E2E_DEV_LIMIT: "invalid" });
      await waitUntil(() => attached.output.includes("FIXTURE_READY"), "root log replay");
      attached.child.kill("SIGINT");
      await exited(attached, 0);
      expect(stops(fx)).toEqual([]);
      expect(isAlive(spawns(fx)[0].pid)).toBe(true);

      const stopped = runDev(root, ["down"], ENV, nested);
      expect(stopped.status, stopped.stderr).toBe(0);
      expect(stops(fx)).toEqual(expectedStops(ctx));
      expect(callbacks(fx)).toContainEqual({
        event: "legacyStop",
        name: ctx.name,
        cwd: root,
        ports: ctx.ports,
      });
      expect(devEntries(fx)).toEqual([]);
      await waitUntil(() => !isAlive(spawns(fx)[0].pid), "local down");
      expect(runDev(root, ["status"], ENV, nested).status).toBe(0);
      expect(runDev(root, ["down"], ENV, nested).status).toBe(0);
      expect(stops(fx)).toEqual(expectedStops(ctx));
    },
    TIMEOUT_MS,
  );

  it(
    "a competing restart cannot mutate or stop the startup owner during readiness",
    async () => {
      const target = prepareTarget();
      const barrier = newBarrier(target.fx, "readiness.release");
      const running = foreground(target, { E2E_READY_BARRIER: barrier }, ["up"]);
      await waitUntil(() => spawns(target.fx).length === 1, "winner blocked during readiness");
      const before = callbacks(target.fx);
      const recorded = devEntries(target.fx);
      const lost = runDev(target.root, ["up", "--restart"], ENV);
      expect(lost.status, lost.stderr).toBe(1);
      expect(callbacks(target.fx)).toEqual(before);
      expect(devEntries(target.fx)).toEqual(recorded);
      expect(stops(target.fx)).toEqual([]);
      expect(spawns(target.fx).every((event) => isAlive(event.pid))).toBe(true);
      writeFileSync(barrier, "release\n");
      await exited(running, 0);
      expect(spawns(target.fx)).toHaveLength(1);
      expect(callbacks(target.fx).filter((event) => event.event === "start")).toHaveLength(2);
      expect(devEntries(target.fx)).toMatchObject([
        { name: target.ctx.name, worktree: target.root },
      ]);
      expect(runDev(target.root, ["down"], ENV).status).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "SIGTERM after readiness stops the recorded identity",
    async () => {
      const target = prepareTarget();
      const running = foreground(target);
      await waitUntil(() => foregroundReady(target), "foreground ready");
      expect(devEntries(target.fx)[0].name).toBe(target.ctx.name);
      running.child.kill("SIGTERM");
      await exited(running, 0);
      expect(stops(target.fx)).toEqual(expectedStops(target.ctx));
      expect(devEntries(target.fx)).toEqual([]);
      await waitUntil(
        () => spawns(target.fx).every((event) => !isAlive(event.pid)),
        "shutdown pids",
      );
    },
    TIMEOUT_MS,
  );

  it(
    "a signal before readiness awaits rollback and retains a failed stop",
    async () => {
      const target = prepareTarget();
      const barrier = newBarrier(target.fx, "ready.release");
      const running = foreground(target, {
        E2E_READY_BARRIER: barrier,
        E2E_CALLBACK_STOP_FAIL: "1",
      });
      await waitUntil(() => spawns(target.fx).length === 1, "spawn before readiness");
      expect(callbacks(target.fx).filter((event) => event.event === "start")).toHaveLength(2);
      running.child.kill("SIGINT");
      await exited(running, 130);
      expect(stops(target.fx)).toEqual(expectedStops(target.ctx));
      await waitUntil(() => !isAlive(spawns(target.fx)[0].pid), "rollback pid");
      expect(devEntries(target.fx)).toMatchObject([
        { name: target.ctx.name, cleanupPending: true },
      ]);
      expect(runDev(target.root, ["down"], ENV).status).toBe(0);
      expect(devEntries(target.fx)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "a signal during unresolved setup invokes no callback and spawns no server",
    async () => {
      const target = prepareTarget(false);
      const barrier = newBarrier(target.fx, "setup.release");
      const grandchildFile = join(target.fx.root, "setup-grandchild.pid");
      const running = foreground(target, {
        E2E_DEV_SETUP_BARRIER: barrier,
        E2E_SETUP_GRANDCHILD_FILE: grandchildFile,
      });
      await waitUntil(() => existsSync(`${barrier}.entered`), "unresolved setup");
      const setupPid = Number(readFileSync(`${barrier}.entered`, "utf-8"));
      expect(setupPid).not.toBe(running.child.pid);
      running.child.kill("SIGINT");
      await exited(running, 130);
      await waitUntil(() => !isAlive(setupPid), "cancelled setup command");
      const grandchild = Number(readFileSync(grandchildFile, "utf8"));
      await waitUntil(() => !isAlive(grandchild), "cancelled setup grandchild");
      writeFileSync(barrier, "release\n");
      expect(callbacks(target.fx)).toEqual([]);
      expect(spawns(target.fx)).toEqual([]);
      expect(devEntries(target.fx)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "external down stops callbacks once and exits the owning foreground",
    async () => {
      const target = prepareTarget();
      const running = foreground(target);
      await waitUntil(
        () => running.output.includes("FIXTURE_READY") && foregroundReady(target),
        "foreground ownership",
      );
      const stopped = runDev(target.root, ["down"], ENV, target.nested);
      expect(stopped.status, stopped.stderr).toBe(0);
      await exited(running, 0);
      expect(stops(target.fx)).toEqual(expectedStops(target.ctx));
      expect(devEntries(target.fx)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "down --all from a defaults-only caller executes victim-only scripts with their recorded identities",
    () => {
      const target = prepareTarget();
      const { fx, root, ctx } = target;
      const other = addWorktree(fx, "three/review", "three");
      setup(fx, other);
      installResourceRecipe(other, "victim-only");
      expect(runDev(other, ["up"], ENV).status).toBe(0);
      expect(runDev(root, ["up"], ENV).status).toBe(0);
      const registeredOther = Object.entries(readWorkspaces(fx.repo).workspaces).find(
        ([, entry]) => entry.worktree === other,
      );
      if (!registeredOther) throw new Error("Missing other victim registration");
      const [name, entry] = registeredOther;
      expect(name).toMatch(/^review-[a-f0-9]{8}$/);
      expect(name).not.toBe(ctx.name);
      const otherCtx = { name, cwd: other, ports: entry.ports ?? {} };
      rmSync(join(fx.repo, "alignfirst.json"));
      renameSync(join(other, "alignfirst.json"), join(other, "alignfirst.jsonc"));
      const result = runDev(fx.repo, ["down", "--all"], ENV);
      expect(result.status, result.stderr).toBe(0);
      expect(stops(fx)).toEqual([...expectedStops(otherCtx), ...expectedStops(ctx)]);
      expect(resourceEvents(fx.repo).filter((event) => event.action === "stop")).toEqual([
        expect.objectContaining({
          version: "victim-only",
          recipeVersion: "victim-only",
          cwd: other,
          ctx: expect.objectContaining({
            name,
            currentWorktree: other,
            ports: otherCtx.ports,
            phase: "stop",
          }),
        }),
      ]);
      expect(existsSync(join(fx.root, "resources", name))).toBe(false);
      expect(devEntries(fx)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "eviction uses the victim recipe and preserves failed stop ownership with companion runtime",
    () => {
      const { fx, root, ctx } = prepareTarget(true, true);
      installResourceRecipe(root, "victim-version");
      installResourceRecipe(fx.repo, "caller-version", { service: false });
      expect(runDev(root, ["up"], ENV).status).toBe(0);
      const path = join(fx.repo, "alignfirst.json");
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.devServer.maxConcurrentDevServers = 1;
      writeFileSync(path, JSON.stringify(manifest));
      const result = runDev(fx.repo, ["up", "--evict"], { ...ENV, E2E_RESOURCE_FAIL: "stop" });
      expect(result.status, result.stderr).toBe(1);
      expect(stops(fx)).toEqual(expectedStops(ctx));
      expect(resourceEvents(fx.repo).find((event) => event.action === "stop")).toMatchObject({
        version: "victim-version",
        recipeVersion: "victim-version",
        cwd: root,
        ctx: { name: ctx.name, ports: ctx.ports },
      });
      expect(devEntries(fx)).toMatchObject([{ name: ctx.name, cleanupPending: true }]);
      expect(spawns(fx)).toHaveLength(1);
      expect(runDev(root, ["down"], ENV).status).toBe(0);
    },
    TIMEOUT_MS,
  );
  it(
    "retains stop work across PID exit, concurrent listing/start and a failed command",
    async () => {
      const target = prepareTarget();
      const { fx, root, ctx } = target;
      installResourceRecipe(root, "barrier-victim");
      const callerManifestPath = join(fx.repo, "alignfirst.json");
      const callerManifest = JSON.parse(readFileSync(callerManifestPath, "utf8"));
      callerManifest.devServer.maxConcurrentDevServers = 1;
      writeFileSync(callerManifestPath, JSON.stringify(callerManifest));
      expect(runDev(root, ["up"], ENV).status).toBe(0);
      const pid = spawns(fx)[0].pid;
      const barrier = newBarrier(fx, "stop.release");
      const stopping = foreground(
        target,
        { E2E_RESOURCE_STOP_BARRIER: barrier, E2E_RESOURCE_FAIL: "stop" },
        ["down"],
      );
      await waitUntil(() => existsSync(`${barrier}.entered`), "stop barrier after PID exit");
      expect(isAlive(pid)).toBe(false);
      expect(runDev(fx.repo, ["list"]).status).toBe(0);
      expect(devEntries(fx).find((entry) => entry.worktree === root)).toMatchObject({
        name: ctx.name,
        cleanupPending: true,
      });
      expect(runDev(root, ["up"], ENV).status).toBe(1);
      expect(spawns(fx)).toHaveLength(1);
      expect(runDev(fx.repo, ["up"], ENV).status).toBe(0);
      const sibling = devEntries(fx).find((entry) => entry.worktree === fx.repo);
      writeFileSync(barrier, "release\n");
      await exited(stopping, 1);
      expect(devEntries(fx).find((entry) => entry.worktree === root)).toMatchObject({
        name: ctx.name,
        cleanupPending: true,
      });
      expect(runDev(root, ["down"], ENV).status).toBe(0);
      expect(devEntries(fx)).toEqual([sibling]);
      expect(existsSync(join(fx.root, "resources", ctx.name))).toBe(false);
      expect(runDev(fx.repo, ["down"], ENV).status).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "down-all retains a missing victim recipe failure while cleaning other targets",
    () => {
      const { fx, root, ctx } = prepareTarget();
      expect(runDev(root, ["up"], ENV).status).toBe(0);
      expect(runDev(fx.repo, ["up"], ENV).status).toBe(0);
      const manifest = join(root, "alignfirst.json");
      const saved = readFileSync(manifest, "utf8");
      rmSync(manifest);
      const failed = runDev(fx.repo, ["down", "--all"], ENV);
      expect(failed.status).toBe(1);
      expect(devEntries(fx)).toMatchObject([{ name: ctx.name, cleanupPending: true }]);
      expect(isAlive(spawns(fx)[0].pid)).toBe(true);
      expect(stops(fx).map((event) => event.name)).toEqual(["fixrepo", "fixrepo"]);
      writeFileSync(manifest, saved);
      expect(runDev(fx.repo, ["down", "--all"], ENV).status).toBe(0);
      expect(devEntries(fx)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "stops a run started with the global default through the detached watchdog",
    async () => {
      const target = prepareTarget();
      const { fx, ctx } = target;
      const settingsPath = join(fx.root, "home", ".alignfirst", "settings.json");
      mkdirSync(dirname(settingsPath), { recursive: true });
      writeFileSync(settingsPath, JSON.stringify({ devServer: { defaultMaxDurationMinutes: 60 } }));
      const trigger = join(fx.root, "expire-now");
      const clockEnv = clockShimEnv(fx.root, trigger);
      const readyBarrier = newBarrier(fx, "watchdog-ready.release");
      const started = foreground(
        target,
        {
          E2E_READY_BARRIER: readyBarrier,
          ...clockEnv,
        },
        ["up"],
      );
      await waitUntil(() => spawns(fx).length === 1, "spawn before readiness");
      const beforeReady = Date.now();
      writeFileSync(readyBarrier, "release\n");
      await exited(started, 0);
      const afterStart = Date.now();
      const [entry] = devEntries(fx);
      expect(entry.instanceId).toBeDefined();
      expect(beforeReady).toBeGreaterThan(Date.parse(entry.startedAt));
      const expiresAt = Date.parse(entry.expiresAt ?? "");
      expect(expiresAt).toBeGreaterThanOrEqual(beforeReady + 60 * 60_000);
      expect(expiresAt).toBeLessThanOrEqual(afterStart + 60 * 60_000);

      writeFileSync(trigger, "");
      await waitUntil(() => devEntries(fx).length === 0, "detached watchdog stop");
      expect(stops(fx)).toEqual(expectedStops(ctx));
      await waitUntil(() => !isAlive(spawns(fx)[0].pid), "expired spawn pid");
    },
    TIMEOUT_MS,
  );

  it.each(["companion", "customProject"] as const)(
    "expires a programmatic run (%s) whose storage differs from the CLI project layout",
    async (mode) => {
      const fx = createFixtureRepo({ portBlock: PORT_BLOCKS.devCallbacks }, (created) =>
        fixtures.push(created),
      );
      const runtimeRecord = join(fx.root, "stop-runtime-dir.txt");
      const manifestPath = join(fx.repo, "alignfirst.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.devServer.servers = [
        {
          kind: "command",
          name: "record-runtime",
          start: { run: "true" },
          stop: {
            run: [
              cliExecutable,
              "-e",
              `require("node:fs").writeFileSync(${JSON.stringify(runtimeRecord)}, JSON.parse(process.env.ALIGNFIRST_WORKSPACE_CONTEXT).runtimeDir)`,
            ],
          },
        },
        manifest.devServer.servers.at(-1),
      ];
      writeFileSync(manifestPath, JSON.stringify(manifest));

      const companionDir = join(fx.root, "programmatic-companion");
      if (mode === "companion") mkdirSync(companionDir, { recursive: true });
      const storage =
        mode === "companion"
          ? resolveWorkspaceStorage(
              { in: "companion", mainWorktree: fx.repo, companionDir },
              fx.repo,
            )
          : undefined;
      const runtimeDir = storage ? storage.runtimeDirName : ".test-runtime";
      const expectedRegistryDir =
        storage?.registryDir ?? join(fx.repo, ".test-runtime", "workspace-registry");
      const expectedRuntimeDir = storage?.runtimeDir ?? join(fx.repo, ".test-runtime");
      const trigger = join(fx.root, "expire-now");
      const clockEnv = clockShimEnv(fx.root, trigger);
      await runDevServer(
        {
          recipe: { kind: "manifest", file: "alignfirst.json", in: "project" },
          runtimeDir,
          storage,
          maxDurationMinutes: 60,
          servers: [
            {
              kind: "spawn",
              name: "ready",
              exec: {
                command: cliExecutable,
                args: ["scripts/ready-server.mjs"],
                cwd: fx.repo,
              },
              detectReady: (log) => log.includes("FIXTURE_READY"),
            },
          ],
        },
        {
          cwd: fx.repo,
          env: { ...process.env, HOME: join(fx.root, "home"), ...ENV, ...clockEnv },
          invocation: { executable: cliExecutable, entryPoint: alignfirstBin },
          output: { text: () => {}, diagnostic: () => {}, write: () => {}, isTTY: false },
          command: parseDevArgs(["up"]),
        },
      );
      const spawnedPid = spawns(fx)[0].pid;
      try {
        writeFileSync(trigger, "");
        await waitUntil(
          () => readDevServers(fx.repo, expectedRegistryDir).servers.length === 0,
          `detached watchdog ${mode} stop`,
        );
        await waitUntil(() => !isAlive(spawnedPid), `expired ${mode} spawn pid`);
        expect(readFileSync(runtimeRecord, "utf8")).toBe(expectedRuntimeDir);
      } finally {
        if (isAlive(spawnedPid)) {
          try {
            process.kill(-spawnedPid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }
    },
    TIMEOUT_MS,
  );
});

function clockShimEnv(root: string, trigger: string): Record<string, string> {
  const clockShim = join(root, "watchdog-clock.cjs");
  writeFileSync(
    clockShim,
    [
      'const { existsSync } = require("node:fs");',
      'if (process.argv.includes("__expire")) {',
      "  const realNow = Date.now;",
      `  Date.now = () => realNow() + (existsSync(${JSON.stringify(trigger)}) ? 65 * 60_000 : 0);`,
      "}",
    ].join("\n"),
  );
  return {
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require ${clockShim}`].filter(Boolean).join(" "),
    BUN_OPTIONS: [process.env.BUN_OPTIONS, `--preload ${clockShim}`].filter(Boolean).join(" "),
  };
}

function prepareTarget(devSetup = true, companionRuntime = false, legacyService = false): Target {
  const fx = createFixtureRepo(
    { portBlock: PORT_BLOCKS.devCallbacks, companionRuntime, legacyService },
    (created) => fixtures.push(created),
  );
  const first = addWorktree(fx, "one/review", "one");
  const root = addWorktree(fx, "two/review", "two");
  for (const worktree of [first, root]) setup(fx, worktree);
  if (devSetup) expect(runDev(root, ["setup"]).status).toBe(0);
  const [name, entry] =
    Object.entries(readWorkspaces(fx.repo).workspaces).find(
      ([, value]) => value.worktree === root,
    ) ?? [];
  if (name === undefined || entry === undefined) throw new Error("Missing target registration");
  expect(name).toMatch(/^review-[a-f0-9]{8}$/);
  const nested = join(root, "nested", "inside");
  mkdirSync(nested, { recursive: true });
  return { fx, root, nested, ctx: { name, cwd: root, ports: entry.ports ?? {} } };
}

function setup(fx: FixtureRepo, worktree: string): void {
  const result = runCli(fx.repo, ["setup"], undefined, worktree);
  expect(result.status, result.stderr).toBe(0);
}

function addWorktree(fx: FixtureRepo, path: string, branch: string): string {
  const target = join(fx.root, path);
  mkdirSync(dirname(target), { recursive: true });
  execFileSync("git", ["worktree", "add", "-b", branch, target], { cwd: fx.repo, stdio: "pipe" });
  return target;
}

function foreground(
  target: Target,
  env: Record<string, string> = {},
  args: string[] = [],
): RunningChild {
  recordDevActivity(target.fx, "dev", args);
  const child = spawn(cliExecutable, [alignfirstBin, "dev", ...args], {
    cwd: target.nested,
    env: { ...process.env, HOME: join(target.fx.root, "home"), ...ENV, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running: RunningChild = { child, output: "", closed: false };
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (data: Buffer) => {
      running.output = (running.output + data.toString()).slice(-16_000);
    });
  }
  child.on("error", (error) => {
    running.output = (running.output + error.message).slice(-16_000);
  });
  child.on("close", () => {
    running.closed = true;
  });
  children.push(running);
  return running;
}

function foregroundReady(target: Target): boolean {
  if (!devEntries(target.fx).some((entry) => entry.worktree === target.root)) return false;
  const file = join(fixtureRegistryDir(target.fx.repo), "dev-startups.json");
  const pending: StartupOwners = JSON.parse(readFileSync(file, "utf8"));
  return pending.owners.every((owner) => owner.worktree !== target.root);
}

async function exited(running: RunningChild, code: number): Promise<void> {
  await waitUntil(() => running.closed, `foreground exit: ${running.output}`);
  expect(running.child.exitCode, running.output).toBe(code);
  expect(running.child.signalCode).toBeNull();
}

function newBarrier(fx: FixtureRepo, name: string): string {
  const path = join(fx.root, name);
  barriers.push(path);
  return path;
}

function callbacks(fx: FixtureRepo): CallbackEvent[] {
  return jsonLines(join(fx.repo, "callback-runs.jsonl"));
}

function stops(fx: FixtureRepo): CallbackEvent[] {
  return callbacks(fx).filter((event) => event.event === "stop");
}

function expectedStops(ctx: ServerContext): CallbackEvent[] {
  return ["cache", "docker"].map((label) => ({ event: "stop", ...ctx, label }));
}

function spawns(fx: FixtureRepo): SpawnEvent[] {
  return jsonLines(join(fx.repo, "spawn-runs.jsonl"));
}

function jsonLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8")
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

function devEntries(fx: FixtureRepo): DevServerEntry[] {
  const file = join(fixtureRegistryDir(fx.repo), "dev-servers.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")).servers : [];
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
