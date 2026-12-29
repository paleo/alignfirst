import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  readFileSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { defaultAlignfirstHome } from "../alignfirst-home.js";
import { writeFileAtomically } from "../atomic-write.js";
import { CliError } from "../cli-error.js";
import { isPlainObject } from "../json-shape.js";
import { acquirePidLock } from "../pid-lock.js";
import { CLI_VERSION_PATTERN } from "../settings.js";

export const DAY_MS = 24 * 60 * 60 * 1000;

const LOCK_DEADLINE_MS = 5 * 60 * 1000;
const LOCK_POLL_MS = 200;

/** The paths of `~/.alignfirst/install/`: one store per OS account, whatever `ALIGNFIRST_HOME`. */
export interface Store {
  root: string;
  releases: string;
  staging: string;
  /** One line: the default release. */
  currentVersion: string;
  launcher: string;
  installRecord: string;
  /** Its modification time is the last background check. */
  lastUpdateCheck: string;
  /** The output of the last background update. */
  updateLog: string;
  /** Held while a call claims the background update. */
  updateClaim: string;
  /** The AlignFirst homes other than the default one that use the store. */
  alignfirstHomes: string;
  /** The store lock, outside the store: it survives the removal of the store. */
  lock: string;
}

/** An install: a record and a default release. */
export interface Install {
  record: InstallRecord;
  defaultVersion: string;
}

/** `install.json`. */
export interface InstallRecord {
  schemaVersion: 1;
  runtime: RuntimeRecord;
  /** The `PATH` entry; absent with `--no-link`. */
  pathEntry?: string;
}

export interface RuntimeRecord {
  kind: "node" | "bun";
  /** Absolute. */
  path: string;
}

export function storeOf(home: string): Store {
  const parent = defaultAlignfirstHome(home);
  const root = join(parent, "install");
  return {
    root,
    releases: join(root, "releases"),
    staging: join(root, "staging"),
    currentVersion: join(root, "current-version"),
    launcher: join(root, "bin", "alignfirst"),
    installRecord: join(root, "install.json"),
    lastUpdateCheck: join(root, "last-update-check"),
    updateLog: join(root, "update.log"),
    updateClaim: join(root, "update-claim"),
    alignfirstHomes: join(root, "alignfirst-homes.json"),
    lock: join(parent, "install.lock"),
  };
}

export function releaseDir(store: Store, version: string): string {
  return join(store.releases, version);
}

/** The CLI entry of the package tree in `directory`, a release or a staged tree. */
export function treeBin(directory: string): string {
  return join(treePackage(directory), "bin", "alignfirst.mjs");
}

/** The module that exports `main`, in a release or a staged tree. */
export function treeCli(directory: string): string {
  return join(treePackage(directory), "dist", "cli.js");
}

function treePackage(directory: string): string {
  return join(directory, "node_modules", "alignfirst");
}

export function releaseBin(store: Store, version: string): string {
  return treeBin(releaseDir(store, version));
}

export function releaseCli(store: Store, version: string): string {
  return treeCli(releaseDir(store, version));
}

export function lastUsedMarker(directory: string): string {
  return join(directory, "last-used");
}

export function readInstall(store: Store): Install | undefined {
  const record = readInstallRecord(store);
  const defaultVersion = readDefaultVersion(store);
  if (record === undefined || defaultVersion === undefined) return;
  return { record, defaultVersion };
}

/** The install, or a failure that names the install command. */
export function requireInstall(store: Store, runnerForm: string): Install {
  const install = readInstall(store);
  if (install !== undefined) return install;
  throw new CliError(
    `Error: the CLI is not installed in ${store.root}. Install it first: \`${runnerForm} install\`.`,
  );
}

/** The default release, or undefined when the store has none. */
export function readDefaultVersion(store: Store): string | undefined {
  let version: string;
  try {
    version = readFileSync(store.currentVersion, "utf8").trim();
  } catch {
    return;
  }
  return CLI_VERSION_PATTERN.test(version) ? version : undefined;
}

export function writeDefaultVersion(store: Store, version: string): void {
  writeFileAtomically(store.currentVersion, `${version}\n`);
}

export function listReleases(store: Store): string[] {
  try {
    return readdirSync(store.releases).filter((name) => CLI_VERSION_PATTERN.test(name));
  } catch {
    return [];
  }
}

/** The release tree holds both entry points of the CLI. */
export function hasRelease(store: Store, version: string): boolean {
  return existsSync(releaseBin(store, version)) && existsSync(releaseCli(store, version));
}

/**
 * Takes a release tree out of the store at once through a rename, then deletes it. Requires the
 * store lock.
 */
export function removeReleaseTree(store: Store, version: string): void {
  mkdirSync(store.staging, { recursive: true });
  const removed = join(store.staging, `${version}.removed`);
  rmSync(removed, { recursive: true, force: true });
  renameSync(releaseDir(store, version), removed);
  rmSync(removed, { recursive: true, force: true });
}

/** The time of the last use of a release, or undefined without a readable marker. */
export function readLastUsed(store: Store, version: string): number | undefined {
  try {
    return statSync(lastUsedMarker(releaseDir(store, version))).mtimeMs;
  } catch {
    return;
  }
}

/** Refreshes the marker when it is absent or older than a day. A read-only home keeps it as is. */
export function refreshLastUsed(store: Store, version: string, now = Date.now()): void {
  const used = readLastUsed(store, version);
  if (used !== undefined && now - used < DAY_MS) return;
  try {
    touch(lastUsedMarker(releaseDir(store, version)), now);
  } catch {
    // A failed refresh only advances the pruning of this release.
  }
}

/** Creates the file, or sets its modification time. */
export function touch(path: string, now = Date.now()): void {
  if (!existsSync(path)) writeFileSync(path, "");
  const time = new Date(now);
  utimesSync(path, time, time);
}

/** The install record, or undefined when it is missing or malformed. */
export function readInstallRecord(store: Store): InstallRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(store.installRecord, "utf8"));
  } catch {
    return;
  }
  if (!isPlainObject(value) || value.schemaVersion !== 1) return;
  const { runtime, pathEntry } = value;
  if (!isPlainObject(runtime)) return;
  if (runtime.kind !== "node" && runtime.kind !== "bun") return;
  if (typeof runtime.path !== "string" || !isAbsolute(runtime.path)) return;
  if (pathEntry !== undefined && (typeof pathEntry !== "string" || !isAbsolute(pathEntry))) return;
  return {
    schemaVersion: 1,
    runtime: { kind: runtime.kind, path: runtime.path },
    ...(pathEntry === undefined ? {} : { pathEntry }),
  };
}

export function writeInstallRecord(store: Store, record: InstallRecord): void {
  writeFileAtomically(store.installRecord, `${JSON.stringify(record, undefined, 2)}\n`);
}

/** Runs `action` under the store lock, waiting while another session holds it. */
export async function withStoreLock<T>(store: Store, action: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(store.lock), { recursive: true });
  const deadline = Date.now() + LOCK_DEADLINE_MS;
  for (;;) {
    const lock = acquirePidLock(store.lock);
    if (lock.kind === "acquired") {
      try {
        return await action();
      } finally {
        lock.release();
      }
    }
    if (Date.now() >= deadline)
      throw new CliError(
        `Error: the store ${store.root} stays locked by process ${lock.pid ?? "unknown"}. ` +
          `Retry when it ends, or remove ${store.lock} if no AlignFirst process runs.`,
      );
    await sleep(LOCK_POLL_MS);
  }
}

/** The package root lies under `releases/` of the store. */
export function isInstalledRelease(home: string, packageRoot: string): boolean {
  try {
    const releases = realpathSync(storeOf(home).releases);
    const path = relative(releases, realpathSync(packageRoot));
    return path !== "" && !path.startsWith("..") && !isAbsolute(path);
  } catch {
    return false;
  }
}
