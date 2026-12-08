import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface PidLock {
  kind: "acquired";
  release(): void;
}

export interface PidLockBusy {
  kind: "busy";
  path: string;
  pid: number | undefined;
}

/** A directory lock that holds the owner's pid. A dead owner's lock is taken over. */
export function acquirePidLock(path: string): PidLock | PidLockBusy {
  if (createLock(path)) return lockHandle(path);
  const pid = readPid(path);
  if (pid !== undefined && processGone(pid)) {
    takeOverStaleLock(path);
    if (createLock(path)) return lockHandle(path);
    return { kind: "busy", path, pid: readPid(path) };
  }
  return { kind: "busy", path, pid };
}

function createLock(path: string): boolean {
  try {
    mkdirSync(path);
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
  try {
    writeFileSync(join(path, "pid"), String(process.pid));
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return true;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function lockHandle(path: string): PidLock {
  return { kind: "acquired", release: () => rmSync(path, { recursive: true, force: true }) };
}

function readPid(path: string): number | undefined {
  try {
    const value = readFileSync(join(path, "pid"), "utf8").trim();
    const pid = Number(value);
    if (/^\d+$/.test(value) && Number.isSafeInteger(pid) && pid > 0) return pid;
  } catch {
    return;
  }
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasCode(error, "ESRCH");
  }
}

// Renaming is atomic: of the processes that saw the same dead pid, exactly one moves the stale lock
// aside. The others find no lock, or the winner's new one.
function takeOverStaleLock(path: string): void {
  const stale = `${path}.${process.pid}.stale`;
  try {
    renameSync(path, stale);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  rmSync(stale, { recursive: true, force: true });
}
