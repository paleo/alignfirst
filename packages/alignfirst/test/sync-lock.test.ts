import { rmSync, symlinkSync } from "node:fs";

import { afterEach, expect, it } from "vitest";

import { acquireSyncLock } from "../src/plans/sync-lock.js";
import { configureGit, git, makeTempDir } from "./helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("shares its lock through a symlink and releases it", () => {
  const dir = fixture();
  const alias = `${dir}-alias`;
  dirs.push(alias);
  symlinkSync(dir, alias);
  const lock = acquireSyncLock(dir);
  expect(lock.kind).toBe("acquired");
  expect(acquireSyncLock(alias)).toMatchObject({ kind: "busy", pid: process.pid });
  if (lock.kind !== "acquired") throw new Error("Expected lock");
  lock.release();
  const next = acquireSyncLock(alias);
  expect(next.kind).toBe("acquired");
  if (next.kind === "acquired") next.release();
});

function fixture(): string {
  const dir = makeTempDir("alignfirst-lock-");
  dirs.push(dir);
  configureGit(dir);
  git(dir, "init", "--quiet");
  return dir;
}
