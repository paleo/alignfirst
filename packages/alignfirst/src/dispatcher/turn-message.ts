import { quoteShell } from "../code/login.js";
import type { ReconciledSession } from "../code/session-file.js";
import { displayPath } from "../format.js";
import type { EventRow, RunEnd, RunOutcome, RunRow } from "./dispatcher-store.js";

/** The `message` event of a loop that starts without a request. */
export const NO_REQUEST = "No request was given: your scope is the tracker.";

const OUTCOMES: readonly RunOutcome[] = ["done", "waiting", "failed"];

export interface TurnMessageInput {
  form: string;
  /** The first turn of a session that continues a loop. */
  continued: boolean;
  pending: EventRow[];
}

export function composeTurnMessage({ form, continued, pending }: TurnMessageInput): string {
  const opening =
    `This session continues a loop that an earlier session began. \`${form} dispatcher status\` ` +
    "gives its state and the messages it received.";
  return [
    ...(continued ? [opening] : []),
    ...pending.map(({ id, kind, body }) => `## Event ${id} (${kind})\n\n${body}`),
  ].join("\n\n");
}

/** The outcome that the last `Outcome:` line of a Result block states. */
export function readOutcome(result: string | undefined): RunOutcome | undefined {
  const line = result?.split("\n").findLast((candidate) => candidate.startsWith("Outcome:"));
  const word = line === undefined ? undefined : /^Outcome:\s*(\w+)/.exec(line)?.[1];
  return OUTCOMES.find((outcome) => outcome === word);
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
    outcome: "failed",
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
  const { status, exitReason, sessionId } = session.frontmatter;
  const succeeded = status === "succeeded";
  const outcome = (succeeded ? readOutcome(session.result) : undefined) ?? "failed";
  const file = quoteArgument(displayPath(startPath, session.path));
  return {
    outcome,
    assistantSessionId: sessionId ?? undefined,
    event: [
      `${nameRun(run)} ended with the outcome ${outcome}.`,
      ...(succeeded ? [] : [`Exit reason: ${exitReason ?? "unknown"}`]),
      `Session: ${sessionId ?? "none"}`,
      `Read its report: \`${form} assistant status ${file} --result\``,
    ].join("\n"),
  };
}

function nameRun({ id, ticket }: RunRow): string {
  return `Assistant run ${id} on ticket ${ticket}`;
}

function quoteArgument(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : quoteShell(value);
}
