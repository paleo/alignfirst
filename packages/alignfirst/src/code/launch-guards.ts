import { realpathSync } from "node:fs";

import { type CodingAgentId, codingAgent } from "../harness/registry.js";
import type { SessionArgs } from "./code-args.js";
import type { SessionRecord } from "./session-file.js";

// Fail-fast launch guards, run against the (healed) session records before anything is written.
// Returns the error to print, or `undefined` when the launch may proceed.
export function checkLaunchGuards(
  args: SessionArgs,
  agent: CodingAgentId,
  realCwd: string,
  ticket: string | undefined,
  records: SessionRecord[],
  machineId: string,
  previous?: SessionRecord,
): string | undefined {
  if (args.resume !== undefined) {
    // A resumed run writes a new session file carrying the same sessionId as the original, so one
    // id can match several records — a running status on any of them blocks.
    const matches = records.filter((r) => r.frontmatter.sessionId === args.resume);
    if (matches.length === 0) return unknownResumeError(args.resume, records);
    const running = matches.find((r) => r.frontmatter.status === "running");
    if (running) {
      return (
        `Error: session ${args.resume} is still running (${running.path}, pid ${running.frontmatter.pid}); ` +
        `${runningRecordAdvice(running, machineId)}.`
      );
    }
    const latest = previous ?? latestRecord(matches);
    if (latest.frontmatter.agent === null) {
      return (
        `Error: session ${args.resume} predates agent-aware sessions and cannot be resumed; ` +
        "start a new session."
      );
    }
    if (latest.frontmatter.agent !== agent) {
      return (
        `Error: session ${args.resume} belongs to agent ${latest.frontmatter.agent}, but the ` +
        `selected agent is ${agent}.`
      );
    }
    const { resumesFromRecordedDirectory } = codingAgent(agent).launch;
    if (
      resumesFromRecordedDirectory === true &&
      !sameRealDirectory(latest.frontmatter.cwd, realCwd)
    ) {
      return (
        `Error: ${agent} session ${args.resume} must resume from its recorded directory ` +
        `${latest.frontmatter.cwd ?? "(missing; start a new session)"}.`
      );
    }
  }
  // Protocol runs only, against other protocol runs: they share the working tree, and
  // `alignfirst ticket --next` reserves no work-file prefix within a ticket.
  if (args.protocol !== undefined) {
    const active = records.filter(
      (r) => r.frontmatter.status === "running" && r.frontmatter.protocol !== null,
    );
    const sameWorktree = active.find((r) => r.frontmatter.cwd === realCwd);
    if (sameWorktree) return busyProtocolError(sameWorktree, "in this worktree", machineId);
    const sameTicket =
      ticket === undefined ? undefined : active.find((r) => r.frontmatter.ticket === ticket);
    if (sameTicket) return busyProtocolError(sameTicket, `on ticket ${ticket}`, machineId);
  }
  return;
}

function sameRealDirectory(recorded: string | null, realCwd: string): boolean {
  if (recorded === null) return false;
  try {
    return realpathSync(recorded) === realCwd;
  } catch {
    return false;
  }
}

function busyProtocolError(record: SessionRecord, scope: string, machineId: string): string {
  return (
    `Error: a ${record.frontmatter.protocol} protocol run is already active ${scope} ` +
    `(${record.path}, pid ${record.frontmatter.pid}); one protocol run at a time per worktree ` +
    `and per ticket; ${runningRecordAdvice(record, machineId)}.`
  );
}

function runningRecordAdvice(record: SessionRecord, machineId: string): string {
  return record.frontmatter.machineId === machineId
    ? "wait for it to finish"
    : "this record was written by another machine or before machine identities: check it on its machine, " +
        "or set its `status` by hand once the run has ended";
}

// The newest record of a non-empty list: a resumed session has one record per run.
export function latestRecord(records: SessionRecord[]): SessionRecord {
  return [...records].sort((a, b) =>
    b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt),
  )[0];
}

export function unknownResumeError(resume: string, records: SessionRecord[]): string {
  if (records.length === 0) {
    return `Error: unknown session id ${resume}; no session records exist.`;
  }
  const recent = [...records]
    .sort((a, b) => b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt))
    .slice(0, 5)
    .map(({ frontmatter: f }) => {
      return `  ${f.sessionId ?? "(no id)"}  ${f.status}  ${f.startedAt}  ticket ${f.ticket ?? "-"}`;
    });
  return `Error: unknown session id ${resume}. Known recent sessions:\n${recent.join("\n")}`;
}
