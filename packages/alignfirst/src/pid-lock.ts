import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isProcessGone, readPidStartTime } from "./process-probe.js";

const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface PidLock {
  kind: "acquired";
  release(): void;
}

export interface PidLockBusy {
  kind: "busy";
  path: string;
  pid: number | undefined;
}

export interface LockHolder {
  pid: number;
  /** Null when unknown: the pid may then belong to another process. */
  startTime: string | null;
}

interface LockOwner extends LockHolder {
  /** The acquisition token, or the pid alone for a lock of an older release. */
  identity: string;
}

/**
 * A directory lock that holds its owner's decimal pid, as older releases read it, the start time of
 * its process, and a token unique to the acquisition. A dead owner's lock is taken over.
 */
export function acquirePidLock(path: string): PidLock | PidLockBusy {
  const token = randomUUID();
  if (publishLock(path, token)) return lockHandle(path, token);
  const owner = readOwner(path);
  if (owner !== undefined && isGone(owner)) {
    reclaimStaleLock(path, owner.identity);
    if (publishLock(path, token)) return lockHandle(path, token);
    return { kind: "busy", path, pid: readOwner(path)?.pid };
  }
  return { kind: "busy", path, pid: owner?.pid };
}

/** The holder of the lock, unless its process is gone. */
export function liveLockHolder(path: string): LockHolder | undefined {
  const owner = readOwner(path);
  return owner === undefined || isGone(owner) ? undefined : owner;
}

function isGone({ pid, startTime }: LockHolder): boolean {
  return isProcessGone(pid, startTime);
}

// The rename publishes the lock with its owner, and fails on a lock that holds files. It replaces
// an empty directory: an older release that died before writing its pid.
function publishLock(path: string, token: string): boolean {
  const staged = `${path}.${token}.tmp`;
  mkdirSync(staged);
  try {
    writeFileSync(join(staged, "token"), token);
    writeFileSync(join(staged, "pid"), String(process.pid));
    const startTime = readPidStartTime(process.pid);
    if (startTime !== null) writeFileSync(join(staged, "start-time"), startTime);
    renameSync(staged, path);
    return true;
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    if (hasCode(error, "ENOTEMPTY") || hasCode(error, "EEXIST")) return false;
    throw error;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

// A live holder's lock is never reclaimed, so the lock still carries the token until the release
// moves it aside.
function lockHandle(path: string, token: string): PidLock {
  return {
    kind: "acquired",
    release: () => {
      if (readOwner(path)?.identity === token) discardLock(path);
    },
  };
}

// The token is read first: when the lock is replaced between the reads, the later ones give
// the new owner, which is live.
function readOwner(path: string): LockOwner | undefined {
  const token = readLockFile(path, "token");
  const pidValue = readLockFile(path, "pid");
  if (pidValue === undefined || !/^\d+$/.test(pidValue)) return;
  const pid = Number(pidValue);
  if (!Number.isSafeInteger(pid) || pid === 0) return;
  const startTime = readLockFile(path, "start-time") ?? null;
  if (token === undefined) return { identity: pidValue, pid, startTime };
  if (TOKEN_PATTERN.test(token)) return { identity: token, pid, startTime };
}

function readLockFile(path: string, name: string): string | undefined {
  try {
    return readFileSync(join(path, name), "utf8").trim();
  } catch {
    return;
  }
}

// The guard, a pid lock inside the stale lock and named after the dead identity, admits one
// reclaimer of that identity at a time. A reclaimer that dies holding it leaves a dead guard, taken
// over the same way. An identity never returns once its lock is gone, so a guard holder that still
// reads it moves aside the stale lock and nothing else.
function reclaimStaleLock(path: string, identity: string): void {
  let guard: PidLock | PidLockBusy;
  try {
    guard = acquirePidLock(join(path, `reclaim-${identity}`));
  } catch (error) {
    // The stale lock is gone.
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  if (guard.kind === "busy") return;
  if (readOwner(path)?.identity === identity) discardLock(path);
  else guard.release();
}

// The rename detaches the lock at once: a reclaimer can no longer create its guard in a directory
// being deleted.
function discardLock(path: string): void {
  const discarded = `${path}.${randomUUID()}.stale`;
  try {
    renameSync(path, discarded);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  rmSync(discarded, { recursive: true, force: true });
}
