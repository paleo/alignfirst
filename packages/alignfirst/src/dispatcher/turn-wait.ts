import type { RunTarget } from "../code/code-cli.js";
import { formatLocalTimestamp } from "../format.js";
import type { AttemptRow, RunRow, WaitCause, WaitRow } from "./dispatcher-store.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The wait before each attempt that follows a failure which is no refusal. */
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

type Attempt = Pick<AttemptRow, "result">;

/** What tells the state of an open wait. */
export interface WaitState extends RunTarget {
  cause: WaitCause;
  /** Oldest first. */
  attempts: Attempt[];
  startedAt: Date;
  resetsAt: Date | undefined;
  nextAttemptAt: Date | undefined;
}

/** Whether the supervisor retries a turn that failed with this exit reason, a refusal apart. */
export function isRetried(exitReason: string | null): boolean {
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
  /** Those of the wait, oldest first. */
  attempts: Attempt[],
  now: number,
): Date | undefined {
  // Each attempt of this wait is a turn that failed.
  if (wait.cause === "failed_turn") return retryAfter(attempts.length, now);
  const probe = nextProbe(wait, now);
  if (probe === undefined) return;
  // A probe that failed tells nothing of the limit: it is retried, and the schedule still stands.
  const retry = retryAfter(countLastFailures(attempts), now);
  return retry !== undefined && retry < probe ? retry : probe;
}

/** The retry that follows that number of failures in a row. Undefined after the last one. */
function retryAfter(failures: number, now: number): Date | undefined {
  const delay = RETRY_DELAYS_MIN[failures - 1];
  return delay === undefined ? undefined : new Date(now + delay * MINUTE_MS);
}

function countLastFailures(attempts: Attempt[]): number {
  return attempts.length - 1 - attempts.findLastIndex(({ result }) => result !== "failed");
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
 * Whether a usage limit holds back the turn or the queued run on `target`. `waits` are the open
 * ones: the wait for a usage limit ends when a probe passes.
 */
export function isHeldBack(waits: WaitState[], target: RunTarget): boolean {
  return findWait(waits, "usage_limit", target) !== undefined;
}

/** The wait of that cause among the open ones: for a usage limit, the one that refuses `target`. */
export function findWait<T extends WaitState>(
  waits: T[],
  cause: WaitCause,
  target: Partial<RunTarget> = {},
): T | undefined {
  return waits.find((wait) => isWaitOf(wait, cause, target));
}

function isWaitOf(wait: WaitState, cause: WaitCause, target: Partial<RunTarget>): boolean {
  return wait.cause === cause && isSameTarget(wait, target);
}

/** Whether both are the same profile and model: a usage limit refuses them together. */
export function isSameTarget(a: Partial<RunTarget>, b: Partial<RunTarget>): boolean {
  return a.profile === b.profile && a.model === b.model;
}

/** What a run of an assistant runs on. */
export function runTarget({ resolvedProfile, resolvedModel }: RunRow): RunTarget {
  return { profile: resolvedProfile, model: resolvedModel };
}

/** Why a held run does not start. `target` is what the limit refuses. */
export function describeHold(target: RunTarget): string {
  return `held until the usage limit of ${describeTarget(target)} is lifted`;
}

export function describeTarget({ profile, model }: RunTarget): string {
  const named = profile === undefined ? "the built-in profile" : `the profile ${profile}`;
  return model === undefined ? named : `${named}, model ${model}`;
}

/** An open wait, as `dispatcher run` and `dispatcher status` print it. */
export function describeWait(
  wait: WaitState,
  /** When the next attempt comes, for a wait that plans none: it runs, or a usage limit holds it. */
  unplanned = "due",
): string {
  const { cause, attempts, resetsAt, nextAttemptAt } = wait;
  const next =
    nextAttemptAt === undefined
      ? unplanned
      : `at ${formatLocalTimestamp(nextAttemptAt, "second")}, or on the next message`;
  if (cause === "failed_turn")
    return `retry ${attempts.length} of ${RETRY_DELAYS_MIN.length} ${next}`;
  const limit = `usage limit of ${describeTarget(wait)} since ${formatLocalTimestamp(wait.startedAt, "second")}`;
  return [
    limit,
    ...(resetsAt === undefined
      ? []
      : [`announced reset at ${formatLocalTimestamp(resetsAt, "second")}`]),
    `next probe ${next}`,
  ].join(", ");
}
