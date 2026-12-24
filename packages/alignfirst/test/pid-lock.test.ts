import type * as Fs from "node:fs";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { acquirePidLock, type PidLock, type PidLockBusy } from "../src/pid-lock.js";
import { makeTempDir } from "./helpers.js";

// Above the Linux pid limit: probing it fails with ESRCH.
const DEAD_PID = "2147483647";
const DEAD_TOKEN = "0b6c3f5e-8a1d-4c2b-9e7f-1a2b3c4d5e6f";

const fsHooks = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  return {
    ...fs,
    renameSync: (from: Fs.PathLike, to: Fs.PathLike) => {
      fsHooks.beforeRename?.(String(from));
      fs.renameSync(from, to);
    },
  };
});

let dir: string;
let path: string;

beforeEach(() => {
  dir = makeTempDir("alignfirst-pid-lock-");
  path = join(dir, "lock");
});

afterEach(() => {
  fsHooks.beforeRename = undefined;
  rmSync(dir, { recursive: true, force: true });
});

it.each([[{ pid: "0" }], [{ pid: "1-../../escape" }], [{ pid: DEAD_PID, token: "../../escape" }]])(
  "leaves an unreadable owner busy: %j",
  (files) => {
    writeLock(path, files);
    expect(acquirePidLock(path)).toEqual({ kind: "busy", path, pid: undefined });
  },
);

it("takes over an empty lock directory", () => {
  mkdirSync(path);
  expect(acquirePidLock(path).kind).toBe("acquired");
});

// Older releases read the decimal pid to take over the lock of a dead process.
it("takes over the lock of a dead process from an older release, and writes the pid alone", () => {
  writeLock(path, { pid: DEAD_PID });
  expect(acquirePidLock(path).kind).toBe("acquired");
  expect(readFileSync(join(path, "pid"), "utf8")).toBe(String(process.pid));
});

// After a reboot, for example. A probe of the pid 1, which belongs to root, fails with EPERM.
it.each([
  ["another one", process.pid],
  ["one of another user", 1],
])("takes over the lock of a dead process whose pid now belongs to %s", (_owner, pid) => {
  writeLock(path, { pid: String(pid), token: DEAD_TOKEN });
  writeFileSync(join(path, "start-time"), "another start");
  expect(acquirePidLock(path).kind).toBe("acquired");
});

it("lets one of two reclaimers of the same dead lock hold it", () => {
  writeLock(path, { pid: DEAD_PID, token: DEAD_TOKEN });
  let rival: PidLock | PidLockBusy | undefined;
  fsHooks.beforeRename = (from) => {
    if (from !== path || rival !== undefined) return;
    // The rival saw the same dead owner and reclaims it while the first moves it aside.
    rival = acquirePidLock(path);
  };
  expect(acquirePidLock(path).kind).toBe("acquired");
  expect(rival?.kind).toBe("busy");
});

it("recovers a takeover interrupted by the death of its reclaimer", () => {
  writeLock(path, { pid: DEAD_PID, token: DEAD_TOKEN });
  writeLock(join(path, `reclaim-${DEAD_TOKEN}`), {
    pid: DEAD_PID,
    token: "7d2e9a41-3b5c-4f6d-8e1a-2b3c4d5e6f70",
  });
  expect(acquirePidLock(path).kind).toBe("acquired");
});

it("leaves the lock of a later holder on release", () => {
  const first = acquirePidLock(path);
  if (first.kind !== "acquired") throw new Error("Expected lock");
  // Removed by hand while its holder still runs.
  rmSync(path, { recursive: true });
  expect(acquirePidLock(path).kind).toBe("acquired");
  first.release();
  expect(acquirePidLock(path)).toEqual({ kind: "busy", path, pid: process.pid });
});

function writeLock(lockPath: string, files: { pid: string; token?: string }): void {
  mkdirSync(lockPath);
  writeFileSync(join(lockPath, "pid"), files.pid);
  if (files.token !== undefined) writeFileSync(join(lockPath, "token"), files.token);
}
