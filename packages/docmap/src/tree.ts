import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { collectAnchors, type ParsedDocument, parseDocument } from "./document.js";

// The file list of a large repository outgrows the default buffer of a child process.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const SYMLINK_MODE = "120000";
const SUBMODULE_MODE = "160000";
// Beyond this many symlinks, a path resolves to nothing, as with the `ELOOP` of the disk.
const MAX_SYMLINK_HOPS = 40;

/**
 * What a score reads outside its document. Paths are relative to the reference root, with `/`
 * separators.
 */
export interface Tree {
  kindOf(path: string): PathKind | undefined;
  topLevelDirectories(): Set<string>;
  /** Whether the ignore rules of the working tree match the path. */
  isIgnored(path: string): boolean;
  /** The parsed document at the path, or `undefined` when no file is there. */
  documentOf(path: string): ParsedDocument | undefined;
  anchorsOf(path: string): Set<string> | undefined;
}

export type PathKind = "file" | "directory";

/**
 * The directory that the paths of the documents resolve from: the Git top level of the working
 * directory, or the working directory outside a Git repository.
 */
export interface ReferenceRoot {
  path: string;
  isGitTopLevel: boolean;
}

interface TreeReader {
  kindOf(path: string): PathKind | undefined;
  topLevelDirectories(): Set<string>;
  readFile(path: string): string;
}

export function findReferenceRoot(cwd: string): ReferenceRoot {
  try {
    return { path: git(cwd, ["rev-parse", "--show-toplevel"]).trim(), isGitTopLevel: true };
  } catch {
    return { path: realpathSync(cwd), isGitTopLevel: false };
  }
}

/** The merge base of `ref` and `HEAD`, or `undefined` when Git cannot compute it. */
export function findMergeBase(root: string, ref: string): string | undefined {
  try {
    return git(root, ["merge-base", "--end-of-options", ref, "HEAD"]).trim();
  } catch {
    return;
  }
}

/** The files renamed since the commit, from their path on the disk to their path at the commit. */
export function findRenames(root: string, commit: string): Map<string, string> {
  const fields = git(root, [
    "diff",
    "--no-relative",
    "--find-renames",
    "--name-status",
    "-z",
    "--diff-filter=R",
    commit,
    "--",
  ]).split("\0");
  const renames = new Map<string, string>();
  // A rename gives three fields: the status, the path at the commit, the path on the disk.
  for (let i = 0; i + 2 < fields.length; i += 3) renames.set(fields[i + 2], fields[i + 1]);
  return renames;
}

/** The tree on the disk, untracked files included. */
export function openDiskTree(root: ReferenceRoot): Tree {
  return openTree(diskReader(root.path), ignoreMatcher(root));
}

/** The tree of a commit. Its ignore rules are those of the working tree. */
export function openCommitTree(root: string, commit: string, workingTree: Tree): Tree {
  return openTree(commitReader(root, commit), (path) => workingTree.isIgnored(path));
}

function openTree(reader: TreeReader, isIgnored: (path: string) => boolean): Tree {
  const documents = new Map<string, ParsedDocument | undefined>();
  const anchors = new Map<string, Set<string> | undefined>();
  const ignored = new Map<string, boolean>();
  let topLevel: Set<string> | undefined;
  const documentOf = (path: string) =>
    cached(documents, path, () =>
      reader.kindOf(path) === "file" ? parseDocument(reader.readFile(path)) : undefined,
    );
  return {
    kindOf: (path) => reader.kindOf(path),
    topLevelDirectories: () => {
      topLevel ??= reader.topLevelDirectories();
      return topLevel;
    },
    isIgnored: (path) => cached(ignored, path, () => isIgnored(path)),
    documentOf,
    anchorsOf: (path) =>
      cached(anchors, path, () => {
        const doc = documentOf(path);
        return doc ? collectAnchors(doc) : undefined;
      }),
  };
}

function cached<T>(cache: Map<string, T>, key: string, compute: () => T): T {
  // A present key holds a `T`, `undefined` included.
  if (cache.has(key)) return cache.get(key) as T;
  const value = compute();
  cache.set(key, value);
  return value;
}

function diskReader(root: string): TreeReader {
  return {
    kindOf: (path) => {
      try {
        return statSync(resolve(root, path)).isDirectory() ? "directory" : "file";
      } catch {
        return;
      }
    },
    topLevelDirectories: () =>
      new Set(
        readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name),
      ),
    readFile: (path) => readFileSync(resolve(root, path), "utf-8"),
  };
}

// A symlink resolves as on the disk: to the entry it points to, within the commit.
function commitReader(root: string, commit: string): TreeReader {
  const { files, symlinks, directories } = listCommit(root, commit);
  const targets = new Map<string, string>();
  const readTarget = (link: string) =>
    cached(targets, link, () => git(root, ["show", `${commit}:${link}`]));
  const resolvePath = (path: string) =>
    symlinks.size === 0 ? path : resolveSymlinks(path, symlinks, readTarget);
  return {
    kindOf: (path) => {
      const resolved = resolvePath(path);
      if (resolved === undefined) return;
      if (files.has(resolved)) return "file";
      if (directories.has(resolved)) return "directory";
    },
    topLevelDirectories: () =>
      new Set([...directories].filter((directory) => !directory.includes("/"))),
    readFile: (path) => git(root, ["show", `${commit}:${resolvePath(path) ?? path}`]),
  };
}

interface CommitEntries {
  files: Set<string>;
  symlinks: Set<string>;
  /** The directories that hold an entry, and the submodules. */
  directories: Set<string>;
}

function listCommit(root: string, commit: string): CommitEntries {
  const entries: CommitEntries = { files: new Set(), symlinks: new Set(), directories: new Set() };
  // An entry reads `<mode> <type> <object>\t<path>`.
  for (const entry of git(root, ["ls-tree", "-r", "-z", commit]).split("\0")) {
    if (entry === "") continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    const mode = entry.slice(0, entry.indexOf(" "));
    if (mode === SYMLINK_MODE) entries.symlinks.add(path);
    else if (mode === SUBMODULE_MODE) entries.directories.add(path);
    else entries.files.add(path);
  }
  const all = [...entries.files, ...entries.symlinks, ...entries.directories];
  for (const directory of collectDirectories(all)) entries.directories.add(directory);
  return entries;
}

/** The path with its symlinks replaced, or `undefined` when a symlink leads out of the commit. */
function resolveSymlinks(
  path: string,
  symlinks: Set<string>,
  readTarget: (link: string) => string,
): string | undefined {
  let pending = path.split("/");
  let resolved = "";
  let hops = 0;
  while (pending.length > 0) {
    const [segment, ...rest] = pending;
    pending = rest;
    const next = resolved === "" ? segment : `${resolved}/${segment}`;
    if (!symlinks.has(next)) {
      resolved = next;
      continue;
    }
    const target = readTarget(next);
    if (++hops > MAX_SYMLINK_HOPS || posix.isAbsolute(target)) return;
    const joined = posix.normalize(posix.join(posix.dirname(next), target));
    if (joined === ".." || joined.startsWith("../")) return;
    // A target may end with `/`, or normalize to `.`.
    const segments = joined.split("/").filter((part) => part !== "" && part !== ".");
    pending = [...segments, ...pending];
    resolved = "";
  }
  return resolved;
}

function collectDirectories(files: string[]): Set<string> {
  const directories = new Set<string>();
  for (const file of files) {
    let dir = posix.dirname(file);
    while (dir !== "." && !directories.has(dir)) {
      directories.add(dir);
      dir = posix.dirname(dir);
    }
  }
  return directories;
}

/** Outside a Git repository, no path is tested against the ignore rules. */
function ignoreMatcher(root: ReferenceRoot): (path: string) => boolean {
  if (!root.isGitTopLevel) return () => false;
  return (path) => {
    try {
      git(root.path, ["check-ignore", "--quiet", "--", path]);
      return true;
    } catch {
      return false;
    }
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ["ignore", "pipe", "ignore"],
  });
}
