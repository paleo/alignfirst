import {
  readLastResult,
  type ReconciledSession,
  type SessionCompletion,
  type SessionFrontmatter,
} from "../code/session-file.js";
import { quoteUsageLimit } from "../code/usage-limit.js";
import { displayPath } from "../format.js";
import { quoteShell } from "../shell-quote.js";
import {
  type AttemptResult,
  type EventRow,
  REPORTED_OUTCOMES,
  type ReportedOutcome,
  type RequeuedRun,
  type RunEnd,
  type RunRow,
} from "./dispatcher-store.js";

/** The `message` event of a loop that starts without a request. */
export const NO_REQUEST = "No request was given: your scope is the tracker.";

export interface TurnMessageInput {
  form: string;
  /** The first turn of a session that continues a loop. */
  continued: boolean;
  /** How the previous attempt at the turn ended, when it did not succeed. */
  previous: AttemptResult | undefined;
  pending: EventRow[];
}

export function composeTurnMessage({
  form,
  continued,
  previous,
  pending,
}: TurnMessageInput): string {
  const opening =
    `This session continues a loop that an earlier session began. \`${form} dispatcher status\` ` +
    "gives its state and the messages it received.";
  const failure =
    previous === "refused"
      ? "A usage limit refused the previous attempt at this turn."
      : "The previous attempt at this turn failed.";
  const notice =
    `${failure} That attempt may have handled some of the events below: check ` +
    `\`${form} dispatcher status\` and the board before you repeat an action.`;
  return [
    ...(continued ? [opening] : []),
    ...(previous === undefined ? [] : [notice]),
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
    assistantId: session?.frontmatter.assistantId ?? undefined,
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
    assistantId: undefined,
    event: [
      `${nameRun(run)} was refused at its launch.`,
      diagnostic === "" ? "It left no diagnostic." : diagnostic,
    ].join("\n"),
  };
}

function endedRun({ form, startPath, run }: RunEndInput, session: ReconciledSession): RunEnd {
  const { status, sessionId, assistantId } = session.frontmatter;
  const succeeded = status === "succeeded";
  const outcome = (succeeded ? readOutcome(session.result) : undefined) ?? "failed";
  const file = quoteArgument(displayPath(startPath, session.path));
  return {
    outcome,
    assistantSessionId: sessionId ?? undefined,
    assistantId: assistantId ?? undefined,
    event: [
      // The supervisor prints the first line alone.
      `${nameRun(run)} ended with the outcome ${outcome}${succeeded ? "" : `, ${describeFailure(session)}`}.`,
      `Session: ${sessionId ?? "none"}`,
      // The bound of the dispatcher's read of the ticket's comments.
      `Queued: ${run.requestedAt.toISOString()}`,
      `Read its report: \`${form} assistant status ${file} --result\``,
    ].join("\n"),
  };
}

/**
 * How a run that a usage limit refused starts again. A run refused before any response of the model
 * did nothing, and its native conversation may not exist: it starts again unchanged. Any other run
 * resumes its session.
 */
export function takeUpRun(
  form: string,
  run: RunRow,
  { frontmatter }: ReconciledSession,
): RequeuedRun {
  const { sessionId } = frontmatter;
  if (sessionId === null || hasMeasuredNoResponse(frontmatter)) return run;
  return { assistantSessionId: sessionId, prompt: composeResumeMessage(form) };
}

// A harness that measures the context of each response has measured none. One that gives a reason
// tells nothing, and its run may have worked.
function hasMeasuredNoResponse({ contextTokens, contextTokensError }: SessionFrontmatter): boolean {
  return contextTokens === null && contextTokensError === null;
}

// The agent runs and the background tasks of the assistant ended with its harness. The last line
// ends every resume message of a dispatcher, as its guide words it. Its check is what lets
// `dispatcher status` read a message left unread from before a run as one that a resume would
// leave unread again. The dispatcher sends no comment to a run that a usage limit holds: the
// assistant reads them on the board.
function composeResumeMessage(form: string): string {
  const notice =
    "A usage limit cut your run short. The agent runs and the background tasks you had launched " +
    "may have stopped with it, and no completion will wake you. Read each pending agent run with " +
    `\`${form} code status\`, resume those that stopped, launch again the waits you still need, ` +
    "then go on.";
  const ending =
    `Run \`${form} assistant awareness\`, then read the comments of the ticket, and the comments ` +
    "and the reviews of its PR/MR, that you have not read.";
  return `${notice}\n\n${ending}`;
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

/** The end of a held run whose usage limit outlasted the probes. `reason`: of the last attempt. */
export function describeAbandonedRun(run: RunRow, reason: string): RunEnd {
  return {
    outcome: "failed",
    assistantSessionId: undefined,
    assistantId: undefined,
    event: [
      `${nameRun(run)} ended with the outcome failed: the wait for its usage limit was given up.`,
      `Last attempt: ${reason}`,
      `Session: ${run.assistantSessionId ?? "none"}`,
    ].join("\n"),
  };
}

function nameRun({ id, ticket }: RunRow): string {
  return `Assistant run ${id} on ticket ${ticket}`;
}

function quoteArgument(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : quoteShell(value);
}
