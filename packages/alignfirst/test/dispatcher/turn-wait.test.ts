import { describe, expect, it } from "vitest";

import type { AttemptResult, WaitRow } from "../../src/dispatcher/dispatcher-store.js";
import { isAttemptedAgain, isHeld, nextAttempt } from "../../src/dispatcher/turn-wait.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The start of the wait. */
const T0 = Date.parse("2026-12-01T10:00:00Z");

describe("a failed turn", () => {
  it.each<[string, string | null, boolean, boolean]>([
    ["is attempted again after an error", "error", true, true],
    // An option of the command, such as the model, is the likely cause.
    ["ends the supervisor before the first successful turn", "error", false, false],
    ["ends the supervisor after an expired login", "auth_required", true, false],
    ["ends the supervisor when a signal stopped it", "terminated", true, false],
    ["is attempted again after a usage limit", "usage_limit", true, true],
    // A cron may start the dispatcher during the outage.
    ["is attempted again after a usage limit on the first turn", "usage_limit", false, true],
  ])("%s", (_name, exitReason, succeeded, expected) => {
    expect(isAttemptedAgain(exitReason, succeeded)).toBe(expected);
  });
});

describe("the retries of a failed turn", () => {
  it.each<[string, number, number | undefined]>([
    ["a minute after the failure", 0, MINUTE],
    ["five minutes after a first retry that failed", 1, 5 * MINUTE],
    ["a quarter of an hour after a second one", 2, 15 * MINUTE],
    ["never after a third one", 3, undefined],
  ])("come %s", (_name, failedRetries, delay) => {
    const now = T0 + HOUR;
    expect(since(nextAttempt(waitOf("failed_turn"), failedRetries, now), now)).toBe(delay);
  });
});

describe("the wait for a usage limit", () => {
  // The schedule of the request, counted from the refusal that opened the wait.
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
  ])("probes %s", (_name, refusedAfter, expected) => {
    expect(since(nextProbe(refusedAfter))).toBe(expected);
  });

  // A reset by hand comes before the announced one: the regular probes never wait for it.
  it.each<[string, number, number]>([
    ["at the regular time before the announced reset", 0, 15 * MINUTE],
    ["2 minutes after the announced reset", 15 * MINUTE, 22 * MINUTE],
    ["at the regular time once that probe is made", 22 * MINUTE, 30 * MINUTE],
  ])("probes %s", (_name, refusedAfter, expected) => {
    expect(since(nextProbe(refusedAfter, new Date(T0 + 20 * MINUTE)))).toBe(expected);
  });
});

describe("a queued run on the profile of the wait", () => {
  it.each<[string, Partial<WaitRow>, AttemptResult[], boolean]>([
    ["is held by a usage limit", {}, [], true],
    ["is held after a probe that failed", {}, ["failed"], true],
    ["starts once a probe has passed", {}, ["refused", "passed"], false],
    // The limit came back between the probe and the turn.
    ["is held after a turn refused behind a probe that passed", {}, ["passed", "refused"], true],
    ["starts during the retries of a failed turn", { cause: "failed_turn" }, [], false],
    ["starts after the end of the wait", { endedAt: new Date(T0) }, ["refused"], false],
  ])("%s", (_name, wait, results, expected) => {
    const limit = { cause: "usage_limit" as const, profile: "a", endedAt: undefined, ...wait };
    const attempts = results.map((result) => ({ result }));
    expect(isHeld({ resolvedProfile: "a" }, limit, attempts)).toBe(expected);
  });
});

/** The probe that follows an attempt refused `refusedAfter` milliseconds after the start. */
function nextProbe(refusedAfter: number, resetsAt?: Date): Date | undefined {
  // The attempts are not counted: the schedule alone decides.
  return nextAttempt(waitOf("usage_limit", resetsAt), 99, T0 + refusedAfter);
}

function waitOf(
  cause: WaitRow["cause"],
  resetsAt?: Date,
): Pick<WaitRow, "cause" | "startedAt" | "resetsAt"> {
  return { cause, startedAt: new Date(T0), resetsAt };
}

function since(date: Date | undefined, origin = T0): number | undefined {
  return date === undefined ? undefined : date.getTime() - origin;
}
