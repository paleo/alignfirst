import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// A process is conclusively gone when probing its pid fails with `ESRCH`, or when the pid now
// belongs to a process with another start time, whoever owns it. A start time that is unknown on
// either side proves nothing.
export function isProcessGone(pid: number, pidStartTime: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return true;
  }
  if (pidStartTime === null) return false;
  const currentStartTime = readPidStartTime(pid);
  return currentStartTime !== null && currentStartTime !== pidStartTime;
}

/** The pid still belongs to the recorded process: required before a signal to a pid read from disk. */
export function isSameProcess(pid: number, pidStartTime: string | null): boolean {
  return pidStartTime !== null && readPidStartTime(pid) === pidStartTime;
}

/** The start time of a process, to compare with another reading only; null when it is unknown. */
export function readPidStartTime(pid: number): string | null {
  if (process.platform === "win32") return null;
  return process.platform === "linux" ? readLinuxStartTime(pid) : readPsStartTime(pid);
}

function readLinuxStartTime(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const fieldsAfterCommand = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fieldsAfterCommand[19] ?? null;
  } catch {
    return null;
  }
}

// The locale and the time zone of the caller change the text that `ps` prints.
function readPsStartTime(pid: number): string | null {
  const { status, stdout } = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    encoding: "utf8",
  });
  const startTime = status === 0 ? stdout.trim() : "";
  return startTime === "" ? null : startTime;
}
