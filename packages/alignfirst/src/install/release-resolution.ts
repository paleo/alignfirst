import type { LaunchEvidence } from "@alignfirst/docmap/invocation";
import { spawn } from "node:child_process";
import { closeSync, openSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { ALIGNFIRST_HOME_VARIABLE } from "../alignfirst-home.js";
import { CliError, toCliError } from "../cli-error.js";
import { peekProjectPin } from "../cli-pin.js";
import type { CommandContext, MainOptions } from "../context.js";
import { externalProcessBaseline } from "../launcher-env.js";
import { acquirePidLock, type PidLock, type PidLockBusy } from "../pid-lock.js";
import { peekReleaseSettings } from "../settings.js";
import { recordAccountHome } from "./account-homes.js";
import { addRelease } from "./add-release.js";
import { runningRuntime } from "./package-manager.js";
import {
  DAY_MS,
  hasRelease,
  isInstalledRelease,
  readInstall,
  refreshLastUsed,
  releaseBin,
  releaseCli,
  type Store,
  storeOf,
  touch,
} from "./store.js";
import { compareVersions } from "./version-order.js";

/** They manage the store, and always run in the launched release. */
export const STORE_COMMANDS = ["install", "update", "uninstall"];
/**
 * They start no background update: `update` runs `skills` as its child, and a background update
 * must not rewrite the skills beside a `skills` command of an older release.
 */
const NO_UPDATE_COMMANDS = [...STORE_COMMANDS, "skills"];
// compat(setup-split): remove in v1
const SETUP_SPLIT_VERSION = "0.28.0-0";
const SETUP_SPLIT_SUBCOMMANDS = ["guide", "status"];
/** The first release that honors `ALIGNFIRST_HOME`, with its prereleases. */
const ALIGNFIRST_HOME_VERSION = "0.38.0-0";

export interface ResolutionInput {
  runningVersion: string;
  /** The running CLI is located under `releases/`. */
  installed: boolean;
  /** `invocation.launcher === "packageRunner"`. */
  runnerLaunch: boolean;
  /** A workspace respawn: it runs in the release that the parent started. */
  respawned: boolean;
  preferInstalled: boolean;
  /** The default release of a complete install. */
  defaultVersion?: string;
  projectPin?: string;
  machinePin?: string;
}

export interface ReleaseResolution {
  storeMode: boolean;
  redirected: boolean;
  target: string;
  /** Store mode, and the target differs from the running version or the call is redirected. */
  handover: boolean;
}

/** What the running `main` resolved, handed over to the target release. */
export interface HandoverSource {
  ctx: CommandContext;
  argv: string[];
  evidence: LaunchEvidence;
  /** The running package root, such as `.../node_modules/alignfirst`. */
  packageRoot: string;
  command: string | undefined;
  respawned: boolean;
  isPinExempt: boolean;
}

/**
 * Resolves the release that must run the call. Returns the exit code of the target release after a
 * handover, or undefined when the running release goes on.
 */
export async function runResolvedRelease(source: HandoverSource): Promise<number | undefined> {
  const { ctx } = source;
  const store = storeOf(ctx.home);
  const settings = peekReleaseSettings(ctx.alignfirstHome);
  const installed = isInstalledRelease(ctx.home, source.packageRoot);
  const input: ResolutionInput = {
    runningVersion: ctx.version,
    installed,
    runnerLaunch: ctx.invocation?.launcher === "packageRunner",
    respawned: source.respawned,
    preferInstalled: settings.preferInstalled,
    // A failed first install may leave a default release, but no install record.
    defaultVersion: readInstall(store)?.defaultVersion,
  };
  // The pins never change the store mode: the project pin is read only in store mode.
  if (!resolveRelease(input).storeMode) return;
  recordAccountHome(store, ctx.alignfirstHome);
  const resolution = resolveRelease({
    ...input,
    // The skills are global: they follow the release of a call outside any project.
    projectPin: source.command === "skills" ? undefined : peekProjectPin(ctx),
    machinePin: settings.cliVersion,
  });
  startDueUpdate(store, ctx.env, {
    autoUpdate: settings.autoUpdate,
    machinePin: settings.cliVersion,
    command: source.command,
  });
  if (!resolution.handover || isPreSplitSetupRead(source, resolution.target)) {
    if (installed) refreshLastUsed(store, ctx.version);
    return;
  }
  if (!honorsAlignfirstHome(source, resolution.target)) return;
  if (!(await ensureTarget(store, resolution.target, source))) return;
  refreshLastUsed(store, resolution.target);
  return handOver(store, resolution, source);
}

export function resolveRelease(input: ResolutionInput): ReleaseResolution {
  // A runner launch of a prerelease requests it explicitly, such as a preview under test. A runner
  // that runs the launcher found on `PATH` reaches the installed release, and is redirected too.
  const redirected =
    !input.respawned &&
    input.runnerLaunch &&
    input.preferInstalled &&
    input.defaultVersion !== undefined &&
    (input.installed || !isPrerelease(input.runningVersion));
  const storeMode = input.installed || redirected;
  const target = input.respawned
    ? input.runningVersion
    : (input.projectPin ??
      input.machinePin ??
      (redirected ? input.defaultVersion : undefined) ??
      input.runningVersion);
  return {
    storeMode,
    redirected,
    target,
    handover: storeMode && (redirected || target !== input.runningVersion),
  };
}

function isPrerelease(version: string): boolean {
  return version.includes("-");
}

export interface UpdateSchedule {
  autoUpdate: boolean;
  machinePin?: string;
  /** The modification time of `last-update-check`, undefined when it is absent. */
  lastCheck?: number;
  now: number;
  command: string | undefined;
}

export function shouldStartUpdate(schedule: UpdateSchedule): boolean {
  if (!schedule.autoUpdate || schedule.machinePin !== undefined) return false;
  if (schedule.command !== undefined && NO_UPDATE_COMMANDS.includes(schedule.command)) return false;
  return schedule.lastCheck === undefined || schedule.now - schedule.lastCheck >= DAY_MS;
}

/**
 * Starts a detached `update` through the launcher, so it runs with the recorded runtime. Its
 * output goes to `update.log`; a failure is silent. Of the concurrent calls that find the check
 * due, the one that holds the claim starts it.
 */
function startDueUpdate(
  store: Store,
  env: NodeJS.ProcessEnv,
  schedule: Omit<UpdateSchedule, "lastCheck" | "now">,
): void {
  const isDue = () =>
    shouldStartUpdate({
      ...schedule,
      lastCheck: modificationTime(store.lastUpdateCheck),
      now: Date.now(),
    });
  if (!isDue()) return;
  let claim: PidLock | PidLockBusy;
  try {
    claim = acquirePidLock(store.updateClaim);
  } catch {
    // A read-only home: no update.
    return;
  }
  if (claim.kind !== "acquired") return;
  try {
    if (isDue()) startUpdate(store, env);
  } finally {
    claim.release();
  }
}

function startUpdate(store: Store, env: NodeJS.ProcessEnv): void {
  try {
    touch(store.lastUpdateCheck);
  } catch {
    return;
  }
  let log: number | undefined;
  try {
    log = openSync(store.updateLog, "w");
    const child = spawn(store.launcher, ["update"], {
      detached: true,
      env: externalProcessBaseline(env),
      stdio: ["ignore", log, log],
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The next attempt comes a day later.
  } finally {
    if (log !== undefined) closeSync(log);
  }
}

function modificationTime(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return;
  }
}

/**
 * Keeps `setup guide` and `setup status` on the launched release when the target predates the
 * split (0.28.0), so a pre-split default or pin neither drops the guide nor rejects `status`.
 */
// compat(setup-split): remove in v1
function isPreSplitSetupRead(source: HandoverSource, target: string): boolean {
  if (source.command !== "setup") return false;
  const subcommand = source.argv[source.respawned ? 4 : 3];
  if (subcommand === undefined || !SETUP_SPLIT_SUBCOMMANDS.includes(subcommand)) return false;
  return compareVersions(target, SETUP_SPLIT_VERSION) < 0;
}

/**
 * An older target ignores `ALIGNFIRST_HOME`: it would read and write the default home. Returns
 * false when a pin-exempt call goes on with the running release instead.
 */
function honorsAlignfirstHome({ ctx, isPinExempt }: HandoverSource, target: string): boolean {
  if (!ctx.alignfirstHome.fromVariable) return true;
  if (compareVersions(target, ALIGNFIRST_HOME_VERSION) >= 0) return true;
  const reason = `alignfirst ${target} ignores ${ALIGNFIRST_HOME_VARIABLE}, supported since 0.38.0`;
  if (!isPinExempt)
    throw new CliError(`Error: ${reason}. Select a later release, or unset the variable.`);
  ctx.stderr.write(`${reason}: alignfirst ${ctx.version} runs this command instead.\n`);
  return false;
}

/**
 * Adds a missing target. Returns false when a pin-exempt call goes on with the running release
 * instead.
 */
async function ensureTarget(
  store: Store,
  target: string,
  { ctx, isPinExempt }: HandoverSource,
): Promise<boolean> {
  if (hasRelease(store, target)) return true;
  ctx.stderr.write(`alignfirst: adding the release ${target} to ${store.root}\n`);
  try {
    await addRelease(store, target, runningRuntime(), ctx.env);
    return true;
  } catch (error) {
    const reason = toCliError(error).message;
    if (!isPinExempt) throw new CliError(`${reason}\nRetry with \`alignfirst install ${target}\`.`);
    ctx.stderr.write(`${reason}\nalignfirst ${ctx.version} runs this command instead.\n`);
    return false;
  }
}

async function handOver(
  store: Store,
  resolution: ReleaseResolution,
  { ctx, argv, evidence }: HandoverSource,
): Promise<number> {
  const env = resolution.redirected ? externalProcessBaseline(ctx.env) : ctx.env;
  const options: MainOptions = {
    argv,
    cwd: ctx.cwd,
    home: ctx.home,
    stdin: ctx.stdin,
    stdout: ctx.stdout,
    stderr: ctx.stderr,
    codeOverrides: ctx.codeOverrides,
    env,
    evidence: {
      ...evidence,
      ...(resolution.redirected ? { env } : {}),
      entryPoint: releaseBin(store, resolution.target),
    },
  };
  // A dynamic import: the target release is only known at run time.
  const target: { main(options: MainOptions): Promise<number> } = await import(
    pathToFileURL(releaseCli(store, resolution.target)).href
  );
  return target.main(options);
}
