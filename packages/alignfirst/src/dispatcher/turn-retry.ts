import { formatLocalTimestamp } from "../format.js";

/** The wait before each retry of a failed turn. */
const RETRY_DELAYS_MIN = [1, 5, 15];

export interface TurnRetry {
  /** From 1. */
  number: number;
  dueAt: Date;
}

/** The retry that follows a number of failed turns in a row. Undefined when the loop ends instead. */
export function retryAfter(
  failures: number,
  /** In epoch milliseconds. */
  failedAt: number,
  exitReason: string | null,
): TurnRetry | undefined {
  // Someone may have stopped a `terminated` turn on purpose. After a `SIGKILL`, its agent may
  // survive, and a retry would run beside it.
  if (exitReason === "auth_required" || exitReason === "terminated") return;
  const delay = RETRY_DELAYS_MIN.at(failures - 1);
  if (delay === undefined) return;
  return { number: failures, dueAt: new Date(failedAt + delay * 60_000) };
}

export function describeRetry({ number, dueAt }: TurnRetry): string {
  return `${number} of ${RETRY_DELAYS_MIN.length} at ${formatLocalTimestamp(dueAt)}, or on the next message`;
}
