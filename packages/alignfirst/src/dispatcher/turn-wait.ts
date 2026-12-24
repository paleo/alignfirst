import { formatLocalTimestamp } from "../format.js";
import type { AttemptRow, RunRow, WaitRow } from "./dispatcher-store.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The wait before each retry of a failed turn. */
const RETRY_DELAYS_MIN = [1, 5, 15];
/** The probes of a usage limit, counted from the refusal that opened the wait. */
const PROBES: readonly ProbePhase[] = [
  { every: 15 * MINUTE_MS, until: 5 * HOUR_MS },
  { every: 6 * HOUR_MS, until: 7 * DAY_MS },
  { every: 7 * DAY_MS, until: 35 * DAY_MS },
];
/** A reset by hand may come before the announced one, which gets a probe of its own. */
const AFTER_RESET_MS = 2 * MINUTE_MS;

interface ProbePhase {
  every: number;
  /** The last probe of the phase. */
  until: number;
}

/** Whether the supervisor attempts again a turn that failed with this exit reason. */
export function isAttemptedAgain(
  exitReason: string | null,
  /** A turn has succeeded since the start of the supervisor. */
  succeeded: boolean,
): boolean {
  if (exitReason === "usage_limit") return true;
  // Before a first success, the cause is likely an option of `dispatcher run`, such as the model.
  if (!succeeded) return false;
  // Someone may have stopped a `terminated` turn on purpose. After a `SIGKILL`, its agent may
  // survive, and a retry would run beside it.
  return exitReason !== "auth_required" && exitReason !== "terminated";
}

/**
 * The next attempt of a wait, from `now` in epoch milliseconds. Undefined after the last one: the
 * supervisor then gives up.
 */
export function nextAttempt(
  wait: Pick<WaitRow, "cause" | "startedAt" | "resetsAt">,
  /** The retries that failed. */
  attempts: number,
  now: number,
): Date | undefined {
  if (wait.cause === "usage_limit") return nextProbe(wait, now);
  const delay = RETRY_DELAYS_MIN[attempts];
  return delay === undefined ? undefined : new Date(now + delay * MINUTE_MS);
}

function nextProbe(
  { startedAt, resetsAt }: Pick<WaitRow, "startedAt" | "resetsAt">,
  now: number,
): Date | undefined {
  const since = startedAt.getTime();
  const scheduled = nextScheduled(now - since);
  if (scheduled === undefined) return;
  const afterReset = resetsAt === undefined ? undefined : resetsAt.getTime() + AFTER_RESET_MS;
  const early = afterReset !== undefined && afterReset > now && afterReset < since + scheduled;
  return new Date(early ? afterReset : since + scheduled);
}

/** The first scheduled probe later than `elapsed`. Both count from the start of the wait. */
function nextScheduled(elapsed: number): number | undefined {
  for (const { every, until } of PROBES) {
    const next = (Math.floor(elapsed / every) + 1) * every;
    if (next <= until) return next;
  }
  return;
}

/**
 * Whether a wait holds a queued run back: a usage limit blocks the profile that the run gets, and no
 * probe has found it lifted.
 */
export function isHeld(
  run: Pick<RunRow, "resolvedProfile">,
  wait: Pick<WaitRow, "cause" | "profile" | "endedAt">,
  /** Those of the wait, oldest first. */
  attempts: Pick<AttemptRow, "result">[],
): boolean {
  if (wait.cause !== "usage_limit" || wait.endedAt !== undefined) return false;
  return attempts.at(-1)?.result !== "passed" && run.resolvedProfile === wait.profile;
}

/** Why a held run does not start. `profile` is the one that the limit blocks. */
export function describeHold(profile: string | undefined): string {
  const blocked = profile === undefined ? "its profile" : `the profile ${profile}`;
  return `held until the usage limit of ${blocked} is lifted`;
}

/** An open wait, as `dispatcher run` and `dispatcher status` print it. */
export function describeWait(
  {
    cause,
    startedAt,
    resetsAt,
    nextAttemptAt,
  }: Pick<WaitRow, "cause" | "startedAt" | "resetsAt" | "nextAttemptAt">,
  /** The retries that failed. */
  attempts: number,
): string {
  const next =
    nextAttemptAt === undefined
      ? "no attempt planned"
      : `at ${formatLocalTimestamp(nextAttemptAt)}, or on the next message`;
  if (cause === "failed_turn") return `retry ${attempts + 1} of ${RETRY_DELAYS_MIN.length} ${next}`;
  return [
    `usage limit since ${formatLocalTimestamp(startedAt)}`,
    ...(resetsAt === undefined ? [] : [`announced reset at ${formatLocalTimestamp(resetsAt)}`]),
    `next attempt ${next}`,
  ].join(", ");
}
