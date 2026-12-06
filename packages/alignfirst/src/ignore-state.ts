import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type IgnoreState = "ignored" | "not ignored" | `ignore state unknown (${string})`;

/**
 * Whether Git ignores the entry `name` at the work tree root `root` through a rule that also
 * matches a symlink. Git matches a directory-only rule (trailing slash) only against an existing
 * directory, so the check runs on a scratch work tree where `name` is absent: it holds a copy of the
 * root `.gitignore` and shares the repository's other ignore sources. `--no-index` also counts a
 * rule that covers tracked files.
 */
export function ignoreState(root: string, name: string): IgnoreState {
  const gitDir = runGit(["-C", root, "rev-parse", "--absolute-git-dir"]);
  if (gitDir.status !== 0) return unknownState(gitDir);
  const scratch = mkdtempSync(join(tmpdir(), "alignfirst-ignore-"));
  try {
    const ignoreFile = join(root, ".gitignore");
    if (existsSync(ignoreFile)) copyFileSync(ignoreFile, join(scratch, ".gitignore"));
    const check = runGit([
      `--git-dir=${gitDir.stdout.trim()}`,
      `--work-tree=${scratch}`,
      "check-ignore",
      "-q",
      "--no-index",
      "--",
      name,
    ]);
    if (check.status === 0) return "ignored";
    if (check.status === 1) return "not ignored";
    return unknownState(check);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGit(args: string[]): GitResult {
  return spawnSync("git", args, { encoding: "utf-8" });
}

function unknownState({ status, stderr }: GitResult): IgnoreState {
  return `ignore state unknown (${stderr.split("\n", 1)[0] || `git exited with ${status}`})`;
}
