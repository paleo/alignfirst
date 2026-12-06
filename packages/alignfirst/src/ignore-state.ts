import { spawnSync } from "node:child_process";

export type IgnoreState = "ignored" | "not ignored" | `ignore state unknown (${string})`;

/**
 * Whether Git ignores the entry `name` at `root` through a rule that also matches a symlink. A
 * directory-only rule (trailing slash) never matches a symlink, so it does not count, even where
 * `name` is a real directory. Git's verbose output names the deciding rule.
 */
export function ignoreState(root: string, name: string): IgnoreState {
  const { status, stdout, stderr } = spawnSync(
    "git",
    ["-C", root, "check-ignore", "--verbose", "-z", "--stdin"],
    { input: `${name}\0`, encoding: "utf-8" },
  );
  if (status === 1) return "not ignored";
  if (status !== 0)
    return `ignore state unknown (${stderr.split("\n", 1)[0] || `git exited with ${status}`})`;
  // Fields: source, line number, pattern, path. A matching negation also exits 0.
  const pattern = stdout.split("\0")[2] ?? "";
  return pattern.startsWith("!") || pattern.endsWith("/") ? "not ignored" : "ignored";
}
