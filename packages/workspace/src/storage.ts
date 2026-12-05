import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { canonicalPath } from "./git.js";
import { ConfigError } from "./errors.js";

export const RUNTIME_DIR = ".data";
export const LEGACY_RUNTIME_DIR = ".local-wt";
export const REGISTRY_SUBDIR = "workspace-registry";

const LOGS_SUBDIR = "logs";

export type RuntimeDirName = typeof RUNTIME_DIR | typeof LEGACY_RUNTIME_DIR;

export interface WorkspaceStorage {
  in: "project" | "companion";
  mainWorktree: string;
  currentWorktree: string;
  registryDir: string;
  runtimeDir: string;
  /** `.local-wt` in legacy mode, decided per storage base (main worktree or companion directory). */
  runtimeDirName: RuntimeDirName;
  companionDir?: string;
}

export interface WorkspaceStorageSelection {
  in: "project" | "companion";
  mainWorktree: string;
  companionDir?: string;
}

/** Resolves addresses only; ownership and persistence belong to the storage lifecycle. */
export function resolveWorkspaceStorage(
  selection: WorkspaceStorageSelection,
  target: string,
): WorkspaceStorage {
  const mainWorktree = canonicalPath(selection.mainWorktree);
  const currentWorktree = canonicalPath(target);
  const companionDir =
    selection.companionDir === undefined ? undefined : canonicalPath(selection.companionDir);
  const base = selection.in === "companion" ? companionDir : mainWorktree;
  if (base === undefined)
    throw new ConfigError("Companion runtime storage requires a companion directory.");
  const runtimeDirName = runtimeDirNameFor(base);
  const runtimeDir =
    selection.in === "project"
      ? join(currentWorktree, runtimeDirName)
      : join(base, runtimeDirName, "worktrees", worktreeId(currentWorktree));
  return {
    in: selection.in,
    mainWorktree,
    currentWorktree,
    registryDir: join(base, runtimeDirName, REGISTRY_SUBDIR),
    runtimeDir,
    runtimeDirName,
    ...(companionDir === undefined ? {} : { companionDir }),
  };
}

/** Legacy mode: the base holds a `.local-wt` registry and no `.data` registry. */
export function runtimeDirNameFor(base: string): RuntimeDirName {
  return entryExists(join(base, LEGACY_RUNTIME_DIR, REGISTRY_SUBDIR)) &&
    !entryExists(join(base, RUNTIME_DIR, REGISTRY_SUBDIR))
    ? LEGACY_RUNTIME_DIR
    : RUNTIME_DIR;
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      return false;
    throw error;
  }
}

/**
 * Absolute paths the kernel owns for the resolved target. A `.data` checkout shares its runtime
 * directory with the project, so the kernel owns only its logs and registry there.
 */
export function kernelOwnedPaths(storage: WorkspaceStorage): string[] {
  if (storage.in === "companion") return [dirname(storage.registryDir)];
  if (storage.runtimeDirName === LEGACY_RUNTIME_DIR) return [storage.runtimeDir];
  return [join(storage.runtimeDir, LOGS_SUBDIR), join(storage.runtimeDir, REGISTRY_SUBDIR)];
}

export interface RuntimePathInput {
  runtimeDir: string;
  storage?: WorkspaceStorage;
}

/** Resolve the selected target, not the command's caller, for every log/progress path. */
export function runtimeDirForTarget(config: RuntimePathInput, target: string): string {
  return config.storage === undefined
    ? resolve(canonicalPath(target), config.runtimeDir)
    : resolveWorkspaceStorage(config.storage, target).runtimeDir;
}

function worktreeId(path: string): string {
  const readable = basename(path)
    .replace(/[^A-Za-z0-9_.-]/g, "_")
    .slice(0, 80);
  const name = readable.length === 0 ? "worktree" : readable;
  return `${name}-${createHash("sha256").update(path).digest("hex")}`;
}
