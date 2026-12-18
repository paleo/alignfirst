import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { collectAnchors, type ParsedDocument, parseDocument } from "./document.js";

// The file list of a large repository outgrows the default buffer of a child process.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * What a score reads outside its document. Paths are relative to the reference root, with `/`
 * separators.
 */
export interface Tree {
  kindOf(path: string): PathKind | undefined;
  isTopLevelDirectory(name: string): boolean;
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
    return git(root, ["merge-base", ref, "HEAD"]).trim();
  } catch {
    return;
  }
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
    isTopLevelDirectory: (name) => {
      topLevel ??= reader.topLevelDirectories();
      return topLevel.has(name);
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

function commitReader(root: string, commit: string): TreeReader {
  const files = new Set(
    git(root, ["ls-tree", "-r", "-z", "--name-only", commit])
      .split("\0")
      .filter((path) => path !== ""),
  );
  const directories = collectDirectories(files);
  return {
    kindOf: (path) => {
      if (files.has(path)) return "file";
      if (directories.has(path)) return "directory";
    },
    topLevelDirectories: () =>
      new Set([...directories].filter((directory) => !directory.includes("/"))),
    readFile: (path) => git(root, ["show", `${commit}:${path}`]),
  };
}

function collectDirectories(files: Set<string>): Set<string> {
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
