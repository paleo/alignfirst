import { expect, it } from "vitest";

import {
  formatResults,
  type ReconciledSession,
  type SessionFrontmatter,
} from "../../src/code/session-file.js";
import type { RunRow } from "../../src/dispatcher/dispatcher-store.js";
import {
  describeFailure,
  describeRunEnd,
  readOutcome,
  type RunEndInput,
  takeUpRun,
} from "../../src/dispatcher/turn-message.js";
import { readTemplate } from "../../src/templates.js";

const REPORT = "Outcome: done\n\nThe PR is open.";
const RUN: RunRow = {
  id: 1,
  dispatcherSessionId: 1,
  ticket: "7",
  assistantSessionId: undefined,
  assistantId: undefined,
  resumed: false,
  prompt: "go",
  profile: undefined,
  resolvedProfile: undefined,
  model: undefined,
  resolvedModel: undefined,
  effort: undefined,
  meta: undefined,
  phase: "running",
  outcome: undefined,
  sessionFile: undefined,
  requestedAt: new Date("2026-12-01T10:00:00Z"),
  startedAt: undefined,
  endedAt: undefined,
};

it.each<[string, string | undefined, string | undefined]>([
  ["the outcome of a report", "Outcome: done\n\nThe PR is open.", "done"],
  ["the first word of the line", "Outcome: waiting for an answer", "waiting"],
  [
    "the last line, after the reports of earlier turns",
    "Outcome: done\n\nOutcome: failed",
    "failed",
  ],
  ["none without a line of its own", "The Outcome: done line is missing.", undefined],
  ["none for an unknown word", "Outcome: partial", undefined],
  ["none without a result", undefined, undefined],
])("reads %s", (_name, result, outcome) => {
  expect(readOutcome(result)).toBe(outcome);
});

// Without its event, the end of a run would never open a turn.
it.each<[string, Partial<RunEndInput>, string, string]>([
  ["refused at its launch", { stderr: "Error: no profile x." }, "failed", "Error: no profile x."],
  ["that ended", { session: session("succeeded", "completed", REPORT) }, "done", "s-7.md"],
  ["that failed", { session: session("failed", "auth_required") }, "failed", "auth_required"],
  [
    "that a stop cut short",
    { session: session("failed", "terminated"), stopped: true },
    "interrupted",
    "s-7",
  ],
  ["that a crash left without a session", { stopped: true }, "interrupted", "assistant new"],
  [
    "that ended by itself just before the stop",
    { session: session("succeeded", "completed", REPORT), stopped: true },
    "done",
    "s-7.md",
  ],
])("tells the end of a run %s", (_name, input, outcome, fact) => {
  const end = describeRunEnd({
    form: "alignfirst",
    startPath: "/project",
    run: RUN,
    session: undefined,
    stopped: false,
    ...input,
  });
  expect(end.outcome).toBe(outcome);
  expect(end.event).toContain("ticket 7");
  expect(end.event).toContain(fact);
});

// Without it, the status cannot count the messages that the assistant left unread.
it.each<[string, ReconciledSession, boolean]>([
  ["that ended", session("succeeded", "completed", REPORT, "1a2b3c4d"), false],
  ["that a stop cut short", session("failed", "terminated", undefined, "1a2b3c4d"), true],
])("gives the assistant ID of the session of a run %s", (_name, ended, stopped) => {
  const end = describeRunEnd({
    form: "alignfirst",
    startPath: "/project",
    run: RUN,
    session: ended,
    stopped,
  });
  expect(end.assistantId).toBe("1a2b3c4d");
});

// The queue time bounds the dispatcher's read of the ticket: a run may wait for a slot.
it("gives the queue time of a run that ended, in UTC", () => {
  const end = describeRunEnd({
    form: "alignfirst",
    startPath: "/project",
    run: { ...RUN, startedAt: new Date("2026-12-01T10:05:00Z") },
    session: session("succeeded", "completed", REPORT),
    stopped: false,
  });
  expect(end.event).toContain("2026-12-01T10:00:00.000Z");
  expect(end.event).not.toContain("2026-12-01T10:05:00.000Z");
});

// The resume of a conversation that does not exist fails, and a run that starts again loses its work.
it.each<[string, Partial<RunRow>, Partial<SessionFrontmatter>, string | undefined, boolean]>([
  ["resumes the session of a run that worked", {}, { contextTokens: 9 }, "s-7", false],
  ["starts again a run refused before any response", {}, {}, undefined, true],
  [
    "resumes again, with its message, a resumed run refused before any response",
    { resumed: true, assistantSessionId: "s-6" },
    {},
    "s-6",
    true,
  ],
  [
    "resumes the session of a run whose harness measures no context",
    {},
    { contextTokensError: "No figure." },
    "s-7",
    false,
  ],
])("after a usage limit, %s", (_name, run, frontmatter, resume, keepsItsMessage) => {
  const refused = session("failed", "usage_limit");
  const next = takeUpRun(
    "alignfirst",
    { ...RUN, ...run },
    { ...refused, frontmatter: { ...refused.frontmatter, ...frontmatter } },
  );
  expect(next.assistantSessionId).toBe(resume);
  expect(next.prompt === RUN.prompt).toBe(keepsItsMessage);
});

// The dispatcher sends no comment to a held run: this line alone covers those posted meanwhile. Its
// check also covers the messages of the attempt that the limit cut: the restart gets a new start
// time, and the status reads a message left unread from before it as a failure. The guide words the
// line for every resume, and the supervisor holds a copy.
it("ends the restart after a usage limit with the ending line of the dispatcher guide", () => {
  const refused = session("failed", "usage_limit");
  const { prompt } = takeUpRun("alignfirst", RUN, {
    ...refused,
    frontmatter: { ...refused.frontmatter, contextTokens: 9 },
  });
  const guide = readTemplate("assistant/playbook/dispatcher.md");
  const [, ending] = /ends with this line:\n\n```text\n(.+)\n```/.exec(guide) ?? [];
  expect(ending).toBeDefined();
  expect(prompt.split("\n").at(-1)).toBe(ending?.replaceAll("{{CMD}}", "alignfirst"));
});

// Provider output may hold a credential, and the dispatcher writes on a board.
it.each([
  [
    "Claude Code",
    'claude profile "c" (HOME: inherited environment): You\'ve hit your Fable limit · resets Dec 17, 2am (Europe/Paris). Switch to another model.',
    "exit reason error: You've hit your Fable limit · resets Dec 17, 2am (Europe/Paris)",
  ],
  [
    "Codex",
    "You’ve hit your usage limit. Visit https://example.com/?key=SECRET",
    "exit reason error: You’ve hit your usage limit",
  ],
  [
    "Grok Build",
    "You hit your weekly limit. Purchase credits: https://example.com/?key=SECRET",
    "exit reason error: You hit your weekly limit",
  ],
  [
    "Antigravity",
    "You've reached your quota limit. Resets SECRET.",
    "exit reason error: You've reached your quota limit",
  ],
  ["another error", "Incorrect API key provided: SECRET", "exit reason error"],
  [
    "an earlier response",
    formatResults(["You've hit your usage limit"], "SECRET"),
    "exit reason error",
  ],
])("tells of a failure only its usage limit: %s", (_name, result, expected) => {
  expect(describeFailure(session("failed", "error", result))).toBe(expected);
});

function session(
  status: SessionFrontmatter["status"],
  exitReason: string,
  result?: string,
  assistantId: string | null = null,
): ReconciledSession {
  return {
    path: "/project/.plans/7/_sessions/s-7.md",
    result,
    frontmatter: {
      status,
      exitReason,
      sessionId: "s-7",
      ticket: "7",
      role: "assistant",
      agent: "claude",
      profile: null,
      protocol: null,
      model: null,
      effort: null,
      command: "",
      meta: null,
      assistantId,
      agentId: null,
      owner: null,
      dispatcher: false,
      pid: null,
      pidStartTime: null,
      machineId: null,
      cwd: null,
      startedAt: "",
      endedAt: null,
      limitResetsAt: null,
      contextTokens: null,
      contextCompacted: false,
      contextTokensError: null,
    },
  };
}
