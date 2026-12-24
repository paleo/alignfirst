import { describe, expect, it } from "vitest";

import type { AttemptKind, AttemptResult, WaitRow } from "../../src/dispatcher/dispatcher-store.js";
import {
  isDoubtful,
  isHeldBack,
  isRetried,
  nextAttempt,
  type WaitState,
} from "../../src/dispatcher/turn-wait.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The start of the wait. */
const T0 = Date.parse("2026-12-01T10:00:00Z");
const FAILED = "failed";

describe("a failed turn", () => {
  it.each<[string, string, boolean]>([
    // On the first turn too: a service may start the dispatcher during an outage.
    ["is retried after an error", "error", true],
    ["ends the supervisor after an expired login", "auth_required", false],
    ["ends the supervisor when a signal stopped it", "terminated", false],
  ])("%s", (_name, exitReason, expected) => {
    expect(isRetried(exitReason)).toBe(expected);
  });
});

describe("the retries of a failed turn", () => {
  it.each<[string, number, number | undefined]>([
    ["a minute after the failure", 1, MINUTE],
    ["five minutes after a first retry that failed", 2, 5 * MINUTE],
    ["a quarter of an hour after a second one", 3, 15 * MINUTE],
    ["never after a third one", 4, undefined],
  ])("come %s", (_name, failures, delay) => {
    const now = T0 + HOUR;
    const attempts = results(...Array<AttemptResult>(failures).fill("failed"));
    expect(since(nextAttempt(waitOf("failed_turn"), attempts, now), now)).toBe(delay);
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

  // A network error on the probe that follows a reset must not cost 6 hours.
  it.each<[string, AttemptResult[], number, number | undefined]>([
    ["a minute after a probe that failed", ["refused", "failed"], 6 * HOUR, 6 * HOUR + MINUTE],
    [
      "15 minutes after a third failure",
      [FAILED, FAILED, FAILED],
      6 * HOUR,
      6 * HOUR + 15 * MINUTE,
    ],
    [
      "at the regular time after a fourth one",
      [FAILED, FAILED, FAILED, FAILED],
      6 * HOUR,
      12 * HOUR,
    ],
    ["at the regular time when it comes first", [FAILED, FAILED, FAILED], 10 * MINUTE, 15 * MINUTE],
    ["never after 35 days", [FAILED], 35 * DAY, undefined],
  ])("probes again %s", (_name, attempts, failedAfter, expected) => {
    const next = nextAttempt(waitOf("usage_limit"), results(...attempts), T0 + failedAfter);
    expect(since(next)).toBe(expected);
  });
});

describe("a queued run", () => {
  const limit = { profile: "a", model: "large" };
  it.each<[string, Partial<WaitState>, AttemptResult[], boolean]>([
    ["is held by a usage limit of its profile and model", {}, ["refused"], true],
    ["is held after a probe that failed", {}, ["refused", "failed"], true],
    ["starts once a probe has passed", {}, ["refused", "passed"], false],
    // The limit came back between the probe and the run.
    ["is held after a refusal behind a probe that passed", {}, ["passed", "refused"], true],
    // A weekly limit of one model leaves the others of the account.
    ["starts under a limit of another model", { model: "small" }, ["refused"], false],
    ["starts under a limit of another profile", { profile: "b" }, ["refused"], false],
    ["starts during the retries of a failed turn", { cause: "failed_turn" }, ["failed"], false],
  ])("%s", (_name, wait, attempts, expected) => {
    const open = { ...waitOf("usage_limit"), nextAttemptAt: undefined, ...limit, ...wait };
    expect(isHeldBack([{ ...open, attempts: results(...attempts) }], limit)).toBe(expected);
  });
});

// A failure wrongly classified as a limit would otherwise run again and again, in silence.
describe("a refusal", () => {
  const limit = { profile: "a", model: "large" };
  const lifted: AttemptResult[] = ["refused", "passed"];
  it.each<[string, AttemptResult[][], Partial<WaitState>, boolean]>([
    ["is doubted once three limits in a row met no probe", [lifted, lifted, lifted], {}, true],
    ["is believed after two of them", [lifted, lifted], {}, false],
    // The limit was real.
    [
      "is believed when a probe met one of them",
      [lifted, ["refused", "refused", "passed"], lifted],
      {},
      false,
    ],
    // Several runs are refused together: they share the open wait.
    ["is believed while a wait blocks", [lifted, lifted, ["refused"]], {}, false],
    ["is believed after limits of another model", [lifted, lifted, lifted], { model: "s" }, false],
  ])("%s", (_name, waits, other, expected) => {
    const open = { ...waitOf("usage_limit"), nextAttemptAt: undefined, ...limit, ...other };
    const recent = waits.map(([refusal, ...probes]) => ({
      ...open,
      attempts: [...results(refusal), ...attemptsOf("probe", ...probes)],
    }));
    expect(isDoubtful(recent, limit)).toBe(expected);
  });

  // The 5-hour windows of a steady work may all end so: their first probe comes after the reset.
  it.each<[string, number, number, boolean]>([
    ["is believed after limits met 5 minutes before their reset", 5, 7, false],
    ["is believed after limits met 12 minutes before their reset", 12, 14, false],
    ["is believed after limits met 14 minutes before their reset", 14, 15, false],
    ["is doubted when the probes passed before the announced reset", 60, 15, true],
  ])("%s", (_name, resetsAfter, passedAfter, expected) => {
    const resetsAt = new Date(T0 + resetsAfter * MINUTE);
    const probedAt = nextProbe(0, resetsAt) ?? new Date(Number.NaN);
    expect(since(probedAt)).toBe(passedAfter * MINUTE);
    const wait: WaitState = {
      ...waitOf("usage_limit", resetsAt),
      ...limit,
      nextAttemptAt: undefined,
      attempts: [...results("refused"), { kind: "probe", result: "passed", attemptedAt: probedAt }],
    };
    expect(isDoubtful([wait, wait, wait], limit)).toBe(expected);
  });
});

/** The probe that follows a refusal `refusedAfter` milliseconds after the start. */
function nextProbe(refusedAfter: number, resetsAt?: Date): Date | undefined {
  return nextAttempt(waitOf("usage_limit", resetsAt), results("refused"), T0 + refusedAfter);
}

function waitOf(
  cause: WaitRow["cause"],
  resetsAt?: Date,
): Pick<WaitRow, "cause" | "startedAt" | "resetsAt"> {
  return { cause, startedAt: new Date(T0), resetsAt };
}

function results(...attempts: AttemptResult[]): WaitState["attempts"] {
  return attemptsOf("turn", ...attempts);
}

function attemptsOf(kind: AttemptKind, ...attempts: AttemptResult[]): WaitState["attempts"] {
  return attempts.map((result) => ({ kind, result, attemptedAt: new Date(T0) }));
}

function since(date: Date | undefined, origin = T0): number | undefined {
  return date === undefined ? undefined : date.getTime() - origin;
}
