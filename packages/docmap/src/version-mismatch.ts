import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { type Invocation, type InvocationCommand, renderCommand } from "./invocation.js";
import { warnUnknownSetting } from "./settings-warning.js";
import {
  findInstalledSkill,
  resolveSkillRoots,
  SKILLS_UPDATE_ARGS,
  skillsCommand,
} from "./skills.js";

const VERSION_MISMATCH_VALUES = ["updateSkills", "error", "ignore"] as const;
const MAX_ATTEMPTS_PER_VERSION = 3;
const ATTEMPT_INTERVAL_MS = 15 * 60 * 1000;
const LOCK_STALE_MS = 60 * 1000;
const RELEASE_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

export type CliPackageName = "alignfirst" | "aligndev";

export interface PinnedVersionCheck {
  packageName: CliPackageName;
  runningVersion: string;
  /** Skill names read for the pin, in order. */
  skills: readonly string[];
  invocation: Invocation;
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  now?: Date;
  /** Test seam. The default spawns the detached child. */
  startUpdate?: SkillsUpdateStarter;
}

export type SkillsUpdateStarter = (command: InvocationCommand, args: readonly string[]) => void;

interface AlignfirstSettings {
  versionMismatch?: VersionMismatchSetting;
}

export type VersionMismatchSetting = (typeof VERSION_MISMATCH_VALUES)[number];

export interface AlignfirstState {
  skillsUpdate?: Partial<Record<CliPackageName, SkillsUpdateAttempts>>;
}

export interface SkillsUpdateAttempts {
  /** The running version that triggered the attempts. */
  version: string;
  attempts: number;
  /** ISO 8601. */
  lastAttemptAt: string;
}

/** An invalid `~/.alignfirst/settings.json`. The message names the file. */
export class SettingsError extends Error {}

/**
 * Compares the running CLI version with the version pinned by the installed skills.
 * Returns the blocking message under `"error"`. Throws `SettingsError` on an invalid settings file.
 */
export function checkPinnedVersion(input: PinnedVersionCheck): string | undefined {
  if (input.invocation.launcher !== "packageRunner") return;
  if (input.runningVersion.includes("-")) return;
  const { versionMismatch = "updateSkills" } = readSettings(input.home);
  if (versionMismatch === "ignore") return;
  const pinned = findPinnedVersion(input);
  if (pinned === undefined || pinned === input.runningVersion) return;
  if (versionMismatch === "error") return renderMismatchError(input, pinned);
  if (isNewer(input.runningVersion, pinned)) tryUpdateSkills(input);
  return;
}

function readSettings(home: string): AlignfirstSettings {
  const file = settingsPath(home);
  const value = readSettingsJson(file);
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw new SettingsError(`${file} must hold a JSON object.`);
  const settings: AlignfirstSettings = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== "versionMismatch") {
      warnUnknownSetting(file, "", key);
      continue;
    }
    if (!isVersionMismatchSetting(entry))
      throw new SettingsError(
        `${file}: versionMismatch must be ${VERSION_MISMATCH_VALUES.map((v) => `"${v}"`).join(", ")}.`,
      );
    settings.versionMismatch = entry;
  }
  return settings;
}

function settingsPath(home: string): string {
  return join(home, ".alignfirst", "settings.json");
}

function readSettingsJson(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) return;
    throw new SettingsError(`cannot read ${file}: ${errorMessage(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SettingsError(`${file} is not valid JSON: ${errorMessage(error)}`);
  }
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVersionMismatchSetting(value: unknown): value is VersionMismatchSetting {
  return VERSION_MISMATCH_VALUES.some((candidate) => candidate === value);
}

/** The `metadata.cli-version` of the first installed skill that carries one. */
function findPinnedVersion({ skills, home, cwd, env }: PinnedVersionCheck): string | undefined {
  const roots = resolveSkillRoots({ home, cwd, env });
  for (const name of skills) {
    const pinned = findInstalledSkill(roots, name)?.cliVersion;
    if (pinned !== undefined) return pinned;
  }
  return;
}

function renderMismatchError(
  { packageName, runningVersion, invocation }: PinnedVersionCheck,
  pinned: string,
): string {
  const update = renderCommand(skillsCommand(invocation), SKILLS_UPDATE_ARGS);
  return [
    `Error: ${packageName} ${runningVersion} is running, but the installed skills pin ${packageName} ${pinned}.`,
    "Install the pinned version globally:",
    `  npm install -g ${packageName}@${pinned}`,
    "Or update the skills:",
    `  ${update}`,
  ].join("\n");
}

/** False when either version is not a plain `x.y.z` release. */
function isNewer(running: string, pinned: string): boolean {
  const a = parseRelease(running);
  const b = parseRelease(pinned);
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < 3; ++i) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function parseRelease(version: string): number[] | undefined {
  const match = RELEASE_PATTERN.exec(version);
  return match === null ? undefined : match.slice(1).map(Number);
}

function tryUpdateSkills(input: PinnedVersionCheck): void {
  const file = join(input.home, ".alignfirst", "state.json");
  const lock = `${file}.lock`;
  if (!acquireLock(lock)) return;
  let recorded: boolean;
  try {
    recorded = recordAttempt(file, input);
  } finally {
    rmSync(lock, { force: true });
  }
  if (!recorded) return;
  const start = input.startUpdate ?? ((command, args) => spawnDetached(command, args, input));
  start(skillsCommand(input.invocation), SKILLS_UPDATE_ARGS);
}

/**
 * Serializes concurrent CLI starts with an exclusive create. A lock older than `LOCK_STALE_MS`
 * comes from a crashed process and is replaced. False when another process holds the lock.
 */
function acquireLock(lock: string): boolean {
  try {
    mkdirSync(dirname(lock), { recursive: true });
    if (createExclusive(lock)) return true;
    if (Date.now() - statSync(lock).mtimeMs < LOCK_STALE_MS) return false;
    rmSync(lock, { force: true });
    return createExclusive(lock);
  } catch {
    return false;
  }
}

/** False when the file exists. */
function createExclusive(file: string): boolean {
  try {
    writeFileSync(file, `${process.pid}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

/** Writes the new attempt to the state file. False when throttled or on a write failure. */
function recordAttempt(file: string, input: PinnedVersionCheck): boolean {
  const { packageName, runningVersion } = input;
  const now = input.now ?? new Date();
  const state = readState(file);
  if (!canAttempt(state, packageName, runningVersion, now)) return false;
  const previous = state.skillsUpdate?.[packageName];
  const attempts = previous?.version === runningVersion ? previous.attempts : 0;
  return writeState(file, {
    ...state,
    skillsUpdate: {
      ...state.skillsUpdate,
      [packageName]: {
        version: runningVersion,
        attempts: attempts + 1,
        lastAttemptAt: now.toISOString(),
      },
    },
  });
}

/** A missing, unreadable or invalid state file counts as empty; so does an invalid record. */
function readState(file: string): AlignfirstState {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  if (!isPlainObject(value) || !isPlainObject(value.skillsUpdate)) return {};
  const skillsUpdate: Partial<Record<CliPackageName, SkillsUpdateAttempts>> = {};
  for (const name of ["alignfirst", "aligndev"] as const) {
    const record = value.skillsUpdate[name];
    if (isSkillsUpdateAttempts(record)) skillsUpdate[name] = record;
  }
  return { skillsUpdate };
}

function isSkillsUpdateAttempts(value: unknown): value is SkillsUpdateAttempts {
  return (
    isPlainObject(value) &&
    typeof value.version === "string" &&
    typeof value.attempts === "number" &&
    typeof value.lastAttemptAt === "string"
  );
}

function canAttempt(
  state: AlignfirstState,
  packageName: CliPackageName,
  runningVersion: string,
  now: Date,
): boolean {
  const own = state.skillsUpdate?.[packageName];
  if (own?.version === runningVersion && own.attempts >= MAX_ATTEMPTS_PER_VERSION) return false;
  return Object.values(state.skillsUpdate ?? {}).every((record) => {
    const elapsed = now.getTime() - Date.parse(record.lastAttemptAt);
    return !(elapsed >= 0 && elapsed < ATTEMPT_INTERVAL_MS);
  });
}

/** Writes through a temporary file and a rename. False on any failure. */
function writeState(file: string, state: AlignfirstState): boolean {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(state, undefined, 2)}\n`);
    renameSync(temporary, file);
    return true;
  } catch {
    rmSync(temporary, { force: true });
    return false;
  }
}

function spawnDetached(
  command: InvocationCommand,
  args: readonly string[],
  { home, env }: PinnedVersionCheck,
): void {
  try {
    const child = spawn(command.executable, [...command.args, ...args], {
      detached: true,
      stdio: "ignore",
      cwd: home,
      env,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // A failed update stays silent: the command runs unchanged.
  }
}
