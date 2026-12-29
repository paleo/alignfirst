import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { AlignfirstHome } from "./alignfirst-home.js";
import { writeFileAtomically } from "./atomic-write.js";
import { isNodeError } from "./errors.js";
import { isProcessGone, readPidStartTime } from "./process-probe.js";

// What a long command of this process declares while it runs.
export interface ActivityInput {
  kind: "agent" | "assistant" | "watch";
  // The caller identity key of the launcher.
  owner: string | null;
  assistantId: string | null;
  agentId: string | null;
  cwd: string;
  ticket: string | null;
  // Absolute.
  sessionFile: string | null;
}

export interface ActivityRecord extends ActivityInput {
  pid: number;
  pidStartTime: string | null;
  startedAt: string;
}

export interface Activity {
  close(): void;
}

// Writes the record of this process. `close` removes it; so does the exit of the process.
// Best-effort: the registry serves `assistant tree` and must never fail or alter a run.
export function openActivity(alignfirstHome: AlignfirstHome, input: ActivityInput): Activity {
  const path = writeActivityRecord(alignfirstHome, input);
  if (path === undefined) return { close() {} };
  const remove = () => removeFile(path);
  process.on("exit", remove);
  return {
    close() {
      process.off("exit", remove);
      remove();
    },
  };
}

function writeActivityRecord(
  alignfirstHome: AlignfirstHome,
  input: ActivityInput,
): string | undefined {
  try {
    const directory = activityDirectory(alignfirstHome);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, `${randomUUID()}.json`);
    const record: ActivityRecord = {
      ...input,
      pid: process.pid,
      pidStartTime: readPidStartTime(process.pid),
      startedAt: new Date().toISOString(),
    };
    writeFileAtomically(path, `${JSON.stringify(record, undefined, 2)}\n`);
    return path;
  } catch {
    return;
  }
}

function activityDirectory(alignfirstHome: AlignfirstHome): string {
  return join(alignfirstHome.path, "activity");
}

function removeFile(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Best-effort: an unwritable directory leaves a stale record for later reaping.
  }
}

// The live records. A record whose process is conclusively gone is deleted; a file that does not
// parse is skipped.
export function listActivity(alignfirstHome: AlignfirstHome): ActivityRecord[] {
  const directory = activityDirectory(alignfirstHome);
  const records: ActivityRecord[] = [];
  for (const name of readRecordNames(directory)) {
    const path = join(directory, name);
    const record = readRecord(path);
    if (record === undefined) continue;
    if (isProcessGone(record.pid, record.pidStartTime)) removeFile(path);
    else records.push(record);
  }
  return records;
}

function readRecordNames(directory: string): string[] {
  try {
    return readdirSync(directory).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
}

function readRecord(path: string): ActivityRecord | undefined {
  try {
    const record: ActivityRecord = JSON.parse(readFileSync(path, "utf8"));
    if (Number.isSafeInteger(record.pid)) return record;
  } catch {
    // Removed meanwhile, or written by hand.
  }
  return;
}
