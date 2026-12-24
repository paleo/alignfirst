import { describe, expect, it } from "vitest";

import { outlastsSession, retryAfter, type TurnFailure } from "../../src/dispatcher/turn-retry.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The first refusal. */
const T0 = Date.parse("2026-12-01T10:00:00Z");

describe("the retries of a failed turn", () => {
  it.each<[string, string[], number | undefined]>([
    ["a minute after a first failure", ["error"], 1],
    ["five minutes after a second one", ["error", "error"], 5],
    ["a quarter of an hour after a third one", ["error", "error", "error"], 15],
    ["never after a fourth one", ["error", "error", "error", "error"], undefined],
    ["never after an expired login", ["auth_required"], undefined],
    ["never after a turn that a signal stopped", ["terminated"], undefined],
    // The refusals of a usage limit are not counted.
    ["five minutes after a second one, whatever the refusals", limited("error", "error"), 5],
  ])("come %s", (_name, exitReasons, delayMinutes) => {
    const retry = retryAfter(exitReasons.map(failure), true);
    expect(retry?.number).toBe(delayMinutes === undefined ? undefined : countOthers(exitReasons));
    expect(sinceLast(retry?.dueAt, exitReasons.length)).toBe(
      delayMinutes === undefined ? undefined : delayMinutes * MINUTE,
    );
  });

  // An option of the command, such as the model, is the likely cause.
  it("do not come before the first successful turn", () => {
    expect(retryAfter([{ at: T0, exitReason: "error" }], false)).toBeUndefined();
  });
});

describe("the wait for a usage limit", () => {
  // The schedule of the request, counted from the first refusal.
  it.each<[string, number, number | undefined]>([
    ["15 minutes after the first refusal", 0, 15 * MINUTE],
    ["at the next quarter of an hour", 31 * MINUTE, 45 * MINUTE],
    ["at 5 hours, the last of the quarters", 4 * HOUR + 46 * MINUTE, 5 * HOUR],
    ["at 6 hours after the quarters", 5 * HOUR + MINUTE, 6 * HOUR],
    ["every 6 hours", 6 * HOUR + MINUTE, 12 * HOUR],
    ["at 7 days, the last of the 6 hours", 6 * DAY + 18 * HOUR + MINUTE, 7 * DAY],
    ["a week after the 7 days", 7 * DAY + MINUTE, 14 * DAY],
    ["at 35 days, the last one", 28 * DAY + MINUTE, 35 * DAY],
    ["never after 35 days", 35 * DAY + MINUTE, undefined],
  ])("tries again %s", (_name, refusedAfter, expected) => {
    const retry = retryAfter(refusals(0, refusedAfter), true);
    expect(sinceFirst(retry?.dueAt)).toBe(expected);
    expect(retry?.number).toBeUndefined();
  });

  it("tries again before the first successful turn", () => {
    expect(sinceFirst(retryAfter(refusals(0), false)?.dueAt)).toBe(15 * MINUTE);
  });

  // A reset by hand comes before the announced one: the regular attempts never wait for it.
  it.each<[string, number, number]>([
    ["at the regular time before the announced reset", 0, 15 * MINUTE],
    ["2 minutes after the announced reset", 15 * MINUTE, 22 * MINUTE],
    ["at the regular time once that attempt is made", 22 * MINUTE, 30 * MINUTE],
  ])("tries again %s", (_name, refusedAfter, expected) => {
    const limitResetsAt = T0 + 20 * MINUTE;
    const failures = refusals(0, refusedAfter).map((refusal) => ({ ...refusal, limitResetsAt }));
    const retry = retryAfter(failures, true);
    expect(sinceFirst(retry?.dueAt)).toBe(expected);
    expect(retry?.usageLimit?.resetsAt).toEqual(new Date(limitResetsAt));
  });

  it("goes on from its first refusal after another failure", () => {
    const failures = [...refusals(0), { at: T0 + 6 * HOUR, exitReason: "error" }];
    const retry = retryAfter([...failures, ...refusals(6 * HOUR + MINUTE)], true);
    expect(sinceFirst(retry?.dueAt)).toBe(12 * HOUR);
    expect(retry?.usageLimit?.since).toEqual(new Date(T0));
  });

  // The refused attempts would pile up in the transcript that each of them resumes.
  it.each<[string, number, boolean]>([
    ["keeps the session for less than an hour", 59 * MINUTE, false],
    ["leaves the session after an hour", HOUR, true],
  ])("%s", (_name, waited, expected) => {
    expect(outlastsSession(retryAfter(refusals(0), true), T0 + waited)).toBe(expected);
  });

  it("keeps the session in the retries of another failure", () => {
    const retry = retryAfter([{ at: T0, exitReason: "error" }], true);
    expect(outlastsSession(retry, T0 + DAY)).toBe(false);
  });
});

function limited(...exitReasons: string[]): string[] {
  return exitReasons.flatMap((exitReason) => ["usage_limit", exitReason]);
}

function countOthers(exitReasons: string[]): number {
  return exitReasons.filter((exitReason) => exitReason !== "usage_limit").length;
}

/** A failure a minute after the previous one. */
function failure(exitReason: string, index: number): TurnFailure {
  return { at: T0 + index * MINUTE, exitReason };
}

function refusals(...after: number[]): TurnFailure[] {
  return after.map((delay) => ({ at: T0 + delay, exitReason: "usage_limit" }));
}

function sinceFirst(date: Date | undefined): number | undefined {
  return date === undefined ? undefined : date.getTime() - T0;
}

/** The delay from the last of `count` failures, each a minute after the previous one. */
function sinceLast(date: Date | undefined, count: number): number | undefined {
  return date === undefined ? undefined : date.getTime() - (T0 + (count - 1) * MINUTE);
}
