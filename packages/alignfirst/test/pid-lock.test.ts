import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { acquirePidLock, type PidLock, type PidLockBusy } from "../src/pid-lock.js";
import { makeTempDir } from "./helpers.js";

// Above the Linux pid limit: probing it fails with ESRCH.
const DEAD_PID = "2147483647";

let dir: string;
let path: string;

beforeEach(() => {
  dir = makeTempDir("alignfirst-pid-lock-");
  path = join(dir, "lock");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it.each(["missing", "0", "1-../../escape"])("leaves an unreadable owner busy: %s", (value) => {
  mkdirSync(path);
  if (value !== "missing") writeFileSync(join(path, "pid"), value);
  expect(acquirePidLock(path)).toEqual({ kind: "busy", path, pid: undefined });
});

it("takes over the lock of a dead process from an older release", () => {
  mkdirSync(path);
  writeFileSync(join(path, "pid"), DEAD_PID);
  expect(acquirePidLock(path).kind).toBe("acquired");
  expect(acquirePidLock(path)).toEqual({ kind: "busy", path, pid: process.pid });
});

it("lets one of two reclaimers of the same dead lock hold it", () => {
  mkdirSync(path);
  writeFileSync(join(path, "pid"), DEAD_PID);
  const kill = process.kill.bind(process);
  let rival: PidLock | PidLockBusy | undefined;
  vi.spyOn(process, "kill").mockImplementationOnce((pid, signal) => {
    // The rival saw the same dead pid and reclaims the lock first.
    rival = acquirePidLock(path);
    return kill(pid, signal);
  });
  const lock = acquirePidLock(path);
  expect(rival?.kind).toBe("acquired");
  expect(lock).toEqual({ kind: "busy", path, pid: process.pid });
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
