import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// `<pid>-<uuid>`, unique to one acquisition. Older releases wrote the pid alone.
const OWNER_PATTERN = /^(\d+)(?:-[0-9a-f-]{36})?$/;

export interface PidLock {
  kind: "acquired";
  release(): void;
}

export interface PidLockBusy {
  kind: "busy";
  path: string;
  pid: number | undefined;
}

interface LockOwner {
  identity: string;
  pid: number;
}

/** A directory lock that holds its owner's pid and token. A dead owner's lock is taken over. */
export function acquirePidLock(path: string): PidLock | PidLockBusy {
  const token = `${process.pid}-${randomUUID()}`;
  if (createLock(path, token)) return lockHandle(path, token);
  const owner = readOwner(path);
  if (owner !== undefined && processGone(owner.pid)) {
    reclaimStaleLock(path, owner.identity);
    if (createLock(path, token)) return lockHandle(path, token);
    return { kind: "busy", path, pid: readOwner(path)?.pid };
  }
  return { kind: "busy", path, pid: owner?.pid };
}

function createLock(path: string, token: string): boolean {
  try {
    mkdirSync(path);
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
  try {
    writeFileSync(join(path, "pid"), token);
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return true;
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

function readOwner(path: string): LockOwner | undefined {
  let identity: string;
  try {
    identity = readFileSync(join(path, "pid"), "utf8").trim();
  } catch {
    return;
  }
  const match = OWNER_PATTERN.exec(identity);
  const pid = Number(match?.[1]);
  if (match && Number.isSafeInteger(pid) && pid > 0) return { identity, pid };
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasCode(error, "ESRCH");
  }
}

// The guard, created inside the lock and named after the dead identity, admits one reclaimer of
// that identity at a time. An identity never returns once its lock is gone, so a guard holder
// that still reads the identity moves aside the stale lock and nothing else. A guard created in
// another lock only ever concerns a gone identity.
function reclaimStaleLock(path: string, identity: string): void {
  const guard = join(path, `reclaim-${identity}`);
  try {
    mkdirSync(guard);
  } catch (error) {
    // The lock is gone, or another process reclaims it.
    if (hasCode(error, "ENOENT") || hasCode(error, "EEXIST")) return;
    throw error;
  }
  if (readOwner(path)?.identity === identity) discardLock(path);
  else rmSync(guard, { recursive: true, force: true });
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
