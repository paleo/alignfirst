import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

import { writeFileAtomically } from "../atomic-write.js";
import { CliError } from "../cli-error.js";
import { withoutLeadingLauncherBins } from "../launcher-env.js";
import { type RuntimeRecord, type Store, storeOf } from "./store.js";

const BINARY = "alignfirst";
const PACKAGE_PATH = "/node_modules/alignfirst/";

export function writeLauncher(store: Store, runtime: RuntimeRecord): void {
  mkdirSync(dirname(store.launcher), { recursive: true });
  writeFileAtomically(store.launcher, renderLauncher(store, runtime), 0o755);
}

/**
 * The POSIX `sh` launcher: it runs the default release with the recorded runtime, or with the
 * runtime of the same kind on `PATH` when the recorded one is gone.
 */
function renderLauncher(store: Store, runtime: RuntimeRecord): string {
  const repair =
    runtime.kind === "bun" ? "bunx --bun alignfirst install" : "npx -y alignfirst install";
  return `#!/bin/sh
# Written by \`alignfirst install\`: it runs the default release of the store.
store=${shellQuote(store.root)}
runtime=${shellQuote(runtime.path)}
version=$(cat "$store/current-version" 2>/dev/null)
if [ -z "$version" ]; then
  echo "alignfirst: the store $store has no default release. Repair it: ${repair}" >&2
  exit 1
fi
cli="$store/releases/$version/node_modules/alignfirst/bin/alignfirst.mjs"
if [ ! -f "$cli" ]; then
  echo "alignfirst: the release $version is missing from $store. Repair it: ${repair}" >&2
  exit 1
fi
if [ ! -x "$runtime" ]; then
  runtime=$(command -v ${runtime.kind}) || {
    echo "alignfirst: ${runtime.kind} is not found. Repair it: ${repair}" >&2
    exit 1
  }
fi
exec "$runtime" "$cli" "$@"
`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The first match: `~/.local/bin` or `~/bin`, in `PATH` order; a directory of `PATH` that holds
 * `brew`; `~/.local/bin`. Each must be writable and hold no foreign `alignfirst`: the launcher and
 * the link of an `alignfirst` package are ours to replace.
 */
export function selectPathEntry(home: string, path: string): string {
  const selected = freePathEntry(home, path);
  if (selected !== undefined) return selected;
  throw new CliError(
    `Error: ${fallbackEntry(home)} exists and is not the AlignFirst launcher. Remove it, or ` +
      "install with --no-link and link the launcher yourself.",
  );
}

/** The entry that `selectPathEntry` takes, none when a foreign `alignfirst` holds the fallback. */
export function freePathEntry(home: string, path: string): string | undefined {
  const { launcher } = storeOf(home);
  const directories = pathDirectories(path);
  const personal = [join(home, ".local", "bin"), join(home, "bin")];
  const usable = (directory: string) =>
    isWritableDirectory(directory) && !holdsForeignEntry(directory, launcher);
  const selected =
    directories.find((directory) => personal.includes(directory) && usable(directory)) ??
    directories.find((directory) => isExecutable(join(directory, "brew")) && usable(directory));
  if (selected !== undefined) return join(selected, BINARY);
  const fallback = fallbackEntry(home);
  return holdsForeignEntry(dirname(fallback), launcher) ? undefined : fallback;
}

/** The last candidate of the entry selection: `~/.local/bin/alignfirst`. */
export function fallbackEntry(home: string): string {
  return join(home, ".local", "bin", BINARY);
}

function pathDirectories(path: string): string[] {
  return withoutLeadingLauncherBins(path)
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => resolve(directory));
}

/** A recorded entry stays valid while its directory is writable and the entry is free or ours. */
export function isReusableEntry(entry: string, launcher: string): boolean {
  const directory = dirname(entry);
  return isWritableDirectory(directory) && !holdsForeignEntry(directory, launcher);
}

function isWritableDirectory(directory: string): boolean {
  try {
    accessSync(directory, constants.W_OK);
    return statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function holdsForeignEntry(directory: string, launcher: string): boolean {
  const entry = join(directory, BINARY);
  if (!exists(entry)) return false;
  return !resolvesTo(entry, launcher) && !linksToPackage(entry);
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The entry is the link of a package manager to the `alignfirst` package, even when it is gone. */
function linksToPackage(entry: string): boolean {
  if (!lstatSync(entry).isSymbolicLink()) return false;
  return resolve(dirname(entry), readlinkSync(entry)).includes(PACKAGE_PATH);
}

/** The entry is a symlink to the launcher, even when the launcher is gone. */
export function resolvesTo(entry: string, launcher: string): boolean {
  try {
    if (!lstatSync(entry).isSymbolicLink()) return false;
    return resolve(dirname(entry), readlinkSync(entry)) === launcher || sameFile(entry, launcher);
  } catch {
    return false;
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Creates or replaces the entry with a symlink to the launcher. */
export function linkLauncher(entry: string, launcher: string): void {
  mkdirSync(dirname(entry), { recursive: true });
  const temporary = `${entry}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  symlinkSync(launcher, temporary);
  renameSync(temporary, entry);
}

/** Removes the entry only when it links to the launcher. */
export function unlinkLauncher(entry: string, launcher: string): void {
  if (resolvesTo(entry, launcher)) rmSync(entry, { force: true });
}

/** The binary is the launcher, or links to it. */
export function runsLauncher(binary: string, launcher: string): boolean {
  return binary === launcher || resolvesTo(binary, launcher);
}

/** The entry runs the launcher, and the launcher is still there to run. */
export function leadsToLauncher(entry: string, launcher: string): boolean {
  return runsLauncher(entry, launcher) && isExecutable(launcher);
}

/** The first `alignfirst` that a shell finds, once a package runner's directories are left out. */
export function findBinaryOnPath(path: string): string | undefined {
  return pathDirectories(path)
    .map((directory) => join(directory, BINARY))
    .find(isExecutable);
}
