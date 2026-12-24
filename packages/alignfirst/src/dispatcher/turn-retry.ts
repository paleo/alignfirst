import type { SessionFrontmatter } from "../code/session-file.js";
import { formatLocalTimestamp } from "../format.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The wait before each retry of a failed turn. */
const RETRY_DELAYS_MIN = [1, 5, 15];
const LIMIT_WAIT_MS = 35 * DAY_MS;
/** The attempts of the wait for a usage limit, counted from its first refusal. */
const LIMIT_ATTEMPTS: readonly AttemptPhase[] = [
  { every: 15 * MINUTE_MS, until: 5 * HOUR_MS },
  { every: 6 * HOUR_MS, until: 7 * DAY_MS },
  { every: 7 * DAY_MS, until: LIMIT_WAIT_MS },
];
/** A reset by hand may come before the announced one, which gets an attempt of its own. */
const AFTER_RESET_MS = 2 * MINUTE_MS;
/** Past this wait, the refused attempts no longer pile up in the transcript of the session. */
const FRESH_SESSION_AFTER_MS = HOUR_MS;

interface AttemptPhase {
  every: number;
  /** The last attempt of the phase. */
  until: number;
}

export interface TurnRetry {
  dueAt: Date;
  /** Among the retries of another failure, from 1. Undefined in the wait for a usage limit. */
  number?: number;
  usageLimit?: LimitWait;
}

/** The wait for a usage limit, whose attempts are not counted. */
export interface LimitWait {
  /** The first refusal. */
  since: Date;
  /** The reset that the harness announced. */
  resetsAt?: Date;
  lastAttemptAt: Date;
}

export interface TurnFailure {
  /** In epoch milliseconds. */
  at: number;
  exitReason: string | null;
  /** The reset that the harness announced for a usage limit, in epoch milliseconds. */
  limitResetsAt?: number;
}

/**
 * The retry that follows the failed turns of a `dispatcher run` since its last success, oldest
 * first. Undefined when the supervisor ends instead.
 */
export function retryAfter(
  failures: readonly TurnFailure[],
  /** A turn has succeeded since the start of the supervisor. */
  succeeded: boolean,
): TurnRetry | undefined {
  const last = failures.at(-1);
  if (last === undefined) return;
  if (isUsageLimit(last)) return limitRetry(failures, last);
  // Before a first success, the cause is likely an option of `dispatcher run`, such as the model.
  if (!succeeded) return;
  // Someone may have stopped a `terminated` turn on purpose. After a `SIGKILL`, its agent may
  // survive, and a retry would run beside it.
  if (last.exitReason === "auth_required" || last.exitReason === "terminated") return;
  const number = failures.filter((failure) => !isUsageLimit(failure)).length;
  const delay = RETRY_DELAYS_MIN.at(number - 1);
  if (delay === undefined) return;
  return { number, dueAt: new Date(last.at + delay * MINUTE_MS) };
}

function isUsageLimit({ exitReason }: TurnFailure): boolean {
  return exitReason === "usage_limit";
}

// Another failure between two refusals does not start the wait again.
function limitRetry(failures: readonly TurnFailure[], last: TurnFailure): TurnRetry | undefined {
  const since = failures.find(isUsageLimit)?.at ?? last.at;
  const scheduled = nextAttempt(last.at - since);
  if (scheduled === undefined) return;
  const { limitResetsAt } = last;
  const afterReset = limitResetsAt === undefined ? undefined : limitResetsAt + AFTER_RESET_MS;
  const early = afterReset !== undefined && afterReset > last.at && afterReset < since + scheduled;
  return {
    dueAt: new Date(early ? afterReset : since + scheduled),
    usageLimit: {
      since: new Date(since),
      resetsAt: limitResetsAt === undefined ? undefined : new Date(limitResetsAt),
      lastAttemptAt: new Date(since + LIMIT_WAIT_MS),
    },
  };
}

/** The first scheduled attempt later than `elapsed`. Both count from the first refusal. */
function nextAttempt(elapsed: number): number | undefined {
  for (const { every, until } of LIMIT_ATTEMPTS) {
    const next = (Math.floor(elapsed / every) + 1) * every;
    if (next <= until) return next;
  }
  return;
}

/** `at` is the end of the turn, in epoch milliseconds. */
export function toTurnFailure(
  { exitReason, limitResetsAt }: Pick<SessionFrontmatter, "exitReason" | "limitResetsAt">,
  at: number,
): TurnFailure {
  const resetsAt = limitResetsAt === null ? Number.NaN : Date.parse(limitResetsAt);
  return { at, exitReason, limitResetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt };
}

/** A usage limit refused one of the failed turns. */
export function waitedForLimit(failures: readonly TurnFailure[]): boolean {
  return failures.some(isUsageLimit);
}

/**
 * The session of a long wait gives way to a fresh one. A session without a successful turn starts a
 * new native conversation at each attempt, so only an open conversation collects the refusals.
 */
export function outlastsSession(retry: TurnRetry | undefined, now: number): boolean {
  const since = retry?.usageLimit?.since;
  return since !== undefined && now - since.getTime() >= FRESH_SESSION_AFTER_MS;
}

export function describeRetry({ number, dueAt, usageLimit }: TurnRetry): string {
  const due = `at ${formatLocalTimestamp(dueAt)}, or on the next message`;
  if (usageLimit === undefined)
    return number === undefined ? due : `${number} of ${RETRY_DELAYS_MIN.length} ${due}`;
  const { since, resetsAt, lastAttemptAt } = usageLimit;
  return [
    `${due}; usage limit since ${formatLocalTimestamp(since)}`,
    ...(resetsAt === undefined ? [] : [`announced reset at ${formatLocalTimestamp(resetsAt)}`]),
    `last attempt at ${formatLocalTimestamp(lastAttemptAt)}`,
  ].join(", ");
}
