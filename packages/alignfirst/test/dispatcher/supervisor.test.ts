import { describe, expect, it } from "vitest";

import type { RunRow, SessionRow } from "../../src/dispatcher/dispatcher-store.js";
import { needsFreshSession, selectStartable } from "../../src/dispatcher/supervisor.js";

const AT = new Date("2026-12-01T10:00:00Z");

describe("needsFreshSession", () => {
  it.each<[string, number | undefined, number, boolean]>([
    ["above the limit", 1001, 1, true],
    ["at the limit, after more than 30 turns", 1000, 31, false],
    ["unknown, after 29 turns", undefined, 29, false],
    ["unknown, after 30 turns", undefined, 30, true],
  ])("judges a context size %s", (_name, contextTokens, turns, expected) => {
    expect(needsFreshSession(sessionRow(contextTokens, turns), 1000)).toBe(expected);
  });
});

describe("selectStartable", () => {
  // Each queued run is numbered from 1. A running run has no number to check.
  it.each<[string, (string | undefined)[], (string | undefined)[], number | undefined, number[]]>([
    ["every run without a limit", [undefined, "a", undefined], ["b"], undefined, [1, 2, 3]],
    ["the first runs within the limit", [undefined, undefined, undefined], ["b"], 3, [1, 2]],
    ["none at the limit", [undefined], ["b"], 1, []],
    ["one run per assistant session", ["a", "a", undefined], [], undefined, [1, 3]],
    ["no run of a session that runs, which takes no place", ["b", undefined], ["b"], 2, [2]],
  ])("selects %s", (_name, queued, running, limit, expected) => {
    const selected = selectStartable(queued.map(runRow), running.map(runRow), limit);
    expect(selected.map(({ id }) => id)).toEqual(expected);
  });
});

function sessionRow(contextTokens: number | undefined, turns: number): SessionRow {
  return {
    id: 1,
    dispatcherId: "d",
    sessionId: "s",
    profile: undefined,
    turns,
    contextTokens,
    endReason: undefined,
    startedAt: AT,
    endedAt: undefined,
  };
}

function runRow(assistantSessionId: string | undefined, index: number): RunRow {
  return {
    id: index + 1,
    dispatcherSessionId: 1,
    ticket: "7",
    assistantSessionId,
    assistantId: undefined,
    resumed: assistantSessionId !== undefined,
    prompt: "go",
    profile: undefined,
    resolvedProfile: undefined,
    model: undefined,
    resolvedModel: undefined,
    effort: undefined,
    meta: undefined,
    phase: "queued",
    outcome: undefined,
    sessionFile: undefined,
    requestedAt: AT,
    startedAt: undefined,
    endedAt: undefined,
  };
}
