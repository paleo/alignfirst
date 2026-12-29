import { expect, it } from "vitest";

import type { RunRow, SessionRow } from "../../src/dispatcher/dispatcher-store.js";
import { computeStats } from "../../src/dispatcher/stats.js";

const AT = new Date("2026-12-01T10:00:00Z");

// The dispatcher session, the ticket, the assistant session, whether it is resumed, the outcome.
type RunCase = [number, string, string | undefined, boolean, RunRow["outcome"]];

it.each<[string, RunCase[], object[]]>([
  [
    "a ticket started and finished by one session",
    [
      [1, "7", "a", false, "waiting"],
      [1, "7", "a", true, "waiting"],
      [1, "7", "a", true, "done"],
      [1, "8", "b", false, "done"],
    ],
    [
      { entireTickets: ["7", "8"], partialTickets: [], averageResumes: 1 },
      { entireTickets: [], partialTickets: [], averageResumes: null },
    ],
  ],
  [
    "a ticket finished by a later session",
    [
      [1, "7", "a", false, "waiting"],
      [2, "7", "a", true, "done"],
    ],
    [
      { entireTickets: [], partialTickets: ["7"], startedAssistants: ["a"], averageResumes: 0 },
      { entireTickets: [], partialTickets: ["7"], resumedAssistants: ["a"], averageResumes: 1 },
    ],
  ],
  [
    "a ticket finished again by a later session",
    [
      [1, "7", "a", false, "done"],
      [2, "7", "a", true, "done"],
    ],
    [{ partialTickets: ["7"] }, { partialTickets: ["7"] }],
  ],
  [
    "a done ticket that a later session resumes without finishing it",
    [
      [1, "7", "a", false, "done"],
      [2, "7", "a", true, "failed"],
    ],
    [{ entireTickets: ["7"] }, { partialTickets: ["7"] }],
  ],
  [
    "a ticket without a done run, and a run that got no session",
    [[1, "7", undefined, false, "failed"]],
    [{ entireTickets: [], partialTickets: ["7"], startedAssistants: [], averageResumes: null }, {}],
  ],
])("counts %s", (_name, cases, expected) => {
  expect(computeStats([sessionRow(1), sessionRow(2)], cases.map(runRow))).toMatchObject(expected);
});

function sessionRow(id: number): SessionRow {
  return {
    id,
    dispatcherId: "a1b2c3d4",
    sessionId: undefined,
    profile: undefined,
    turns: 1,
    contextTokens: undefined,
    endReason: undefined,
    startedAt: AT,
    endedAt: undefined,
  };
}

function runRow(
  [dispatcherSessionId, ticket, assistantSessionId, resumed, outcome]: RunCase,
  index: number,
): RunRow {
  return {
    id: index + 1,
    dispatcherSessionId,
    ticket,
    assistantSessionId,
    assistantId: undefined,
    resumed,
    prompt: "go",
    profile: undefined,
    resolvedProfile: undefined,
    model: undefined,
    resolvedModel: undefined,
    effort: undefined,
    meta: undefined,
    phase: "ended",
    outcome,
    sessionFile: undefined,
    requestedAt: AT,
    startedAt: AT,
    endedAt: AT,
  };
}
