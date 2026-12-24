import { quoteShell } from "../code/login.js";
import {
  readLastResult,
  type ReconciledSession,
  type SessionCompletion,
} from "../code/session-file.js";
import { quoteUsageLimit } from "../code/usage-limit.js";
import { displayPath } from "../format.js";
import {
  type EventRow,
  REPORTED_OUTCOMES,
  type ReportedOutcome,
  type RunEnd,
  type RunRow,
} from "./dispatcher-store.js";

/** The `message` event of a loop that starts without a request. */
export const NO_REQUEST = "No request was given: your scope is the tracker.";

export interface TurnMessageInput {
  form: string;
  /** The first turn of a session that continues a loop. */
  continued: boolean;
  /** The previous attempt at the turn failed. */
  retried: boolean;
  /** A usage limit refused an earlier attempt at the turn. */
  limitLifted: boolean;
  pending: EventRow[];
}

export function composeTurnMessage({
  form,
  continued,
  retried,
  limitLifted,
  pending,
}: TurnMessageInput): string {
  const opening =
    `This session continues a loop that an earlier session began. \`${form} dispatcher status\` ` +
    "gives its state and the messages it received.";
  const notice =
    "The previous attempt at this turn failed. It may have handled some of the events below: " +
    `check \`${form} dispatcher status\` and the board before you repeat an action.`;
  // The dispatcher guide keys the resume of the stopped runs on this sentence.
  const lifted =
    "A usage limit refused the earlier attempts at this turn. The limit is now lifted for your " +
    "session.";
  return [
    ...(continued ? [opening] : []),
    ...(limitLifted ? [lifted] : []),
    ...(retried ? [notice] : []),
    ...pending.map(({ id, kind, body }) => `## Event ${id} (${kind})\n\n${body}`),
  ].join("\n\n");
}

/** The outcome that the report of a Result block states. */
export function readOutcome(result: string | undefined): ReportedOutcome | undefined {
  const report = result === undefined ? undefined : readReport(result);
  const word = report === undefined ? undefined : /^Outcome:\s*(\w+)/.exec(report)?.[1];
  return REPORTED_OUTCOMES.find((outcome) => outcome === word);
}

/** The report of a Result block: the text from its last `Outcome:` line. */
export function readReport(result: string): string | undefined {
  const lines = result.split("\n");
  const start = lines.findLastIndex((line) => line.startsWith("Outcome:"));
  return start === -1 ? undefined : lines.slice(start).join("\n");
}

export interface RunEndInput {
  form: string;
  startPath: string;
  run: RunRow;
  /** Undefined when the run left no readable session file. */
  session: ReconciledSession | undefined;
  /** The diagnostic of the child. */
  stderr?: string;
  /** The supervisor stopped or crashed during the run. */
  stopped: boolean;
}

/** The end of an assistant run, as its row and its event record it. */
export function describeRunEnd(input: RunEndInput): RunEnd {
  const { session, stopped } = input;
  if (stopped && (session === undefined || isCutShort(session))) return interruptedRun(input);
  return session === undefined ? refusedRun(input) : endedRun(input, session);
}

// A run may end by itself just before the stop reaches it: its report then counts.
function isCutShort({ frontmatter }: ReconciledSession): boolean {
  return frontmatter.status === "running" || frontmatter.exitReason === "terminated";
}

function interruptedRun({ form, run, session }: RunEndInput): RunEnd {
  const sessionId = session?.frontmatter.sessionId ?? run.assistantSessionId;
  return {
    outcome: "interrupted",
    assistantSessionId: sessionId,
    event: [
      `${nameRun(run)} was interrupted: the supervisor stopped during the run.`,
      sessionId === undefined
        ? `It has no session to resume: start it again with \`${form} assistant new\`.`
        : `Resume its session: ${sessionId}`,
    ].join("\n"),
  };
}

function refusedRun({ run, stderr }: RunEndInput): RunEnd {
  const diagnostic = stderr?.trim() ?? "";
  return {
    outcome: "failed",
    assistantSessionId: undefined,
    event: [
      `${nameRun(run)} was refused at its launch.`,
      diagnostic === "" ? "It left no diagnostic." : diagnostic,
    ].join("\n"),
  };
}

function endedRun({ form, startPath, run }: RunEndInput, session: ReconciledSession): RunEnd {
  const { status, sessionId } = session.frontmatter;
  const succeeded = status === "succeeded";
  const outcome = (succeeded ? readOutcome(session.result) : undefined) ?? "failed";
  const file = quoteArgument(displayPath(startPath, session.path));
  return {
    outcome,
    assistantSessionId: sessionId ?? undefined,
    event: [
      // The supervisor prints the first line alone.
      `${nameRun(run)} ended with the outcome ${outcome}${succeeded ? "" : `, ${describeFailure(session)}`}.`,
      `Session: ${sessionId ?? "none"}`,
      `Read its report: \`${form} assistant status ${file} --result\``,
    ].join("\n"),
  };
}

/**
 * The exit reason of a failed run, with the usage limit that stopped it, if any. Any other error
 * stays in the session file: it may be raw provider output or stderr, which may hold a credential.
 */
export function describeFailure({ frontmatter, result }: SessionCompletion): string {
  const limit = result === undefined ? undefined : quoteUsageLimit(readLastResult(result));
  return describeExit(frontmatter.exitReason, limit);
}

/** `limit` is the sentence of a usage limit, as `quoteUsageLimit` gives it. */
export function describeExit(exitReason: string | null, limit: string | undefined): string {
  const reason = `exit reason ${exitReason ?? "unknown"}`;
  return limit === undefined ? reason : `${reason}: ${limit}`;
}

function nameRun({ id, ticket }: RunRow): string {
  return `Assistant run ${id} on ticket ${ticket}`;
}

function quoteArgument(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : quoteShell(value);
}
