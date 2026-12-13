import { readFileSync } from "node:fs";

// A process is conclusively gone when probing its pid fails with `ESRCH`, or when the pid now
// belongs to a process with another Linux start time. `EPERM`, or a start time that is unknown on
// either side, proves nothing.
export function isProcessGone(pid: number, pidStartTime: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
  if (pidStartTime === null) return false;
  const currentStartTime = readPidStartTime(pid);
  return currentStartTime !== null && currentStartTime !== pidStartTime;
}

export function readPidStartTime(pid: number): string | null {
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const fieldsAfterCommand = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fieldsAfterCommand[19] ?? null;
  } catch {
    return null;
  }
}
