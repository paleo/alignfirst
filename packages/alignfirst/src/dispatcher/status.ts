import { readMachineId } from "../code/machine-id.js";
import {
  currentSessionPath,
  listSessionRecords,
  readCompletion,
  type SessionFrontmatter,
  type SessionRecord,
} from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import { formatLocalTimestamp } from "../format.js";
import { liveLockHolder } from "../pid-lock.js";
import { resolveProjectLayout } from "../project-layout.js";
import { escapeControlCharacters } from "../project/format.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  addEvent,
  type AttemptKind,
  type AttemptResult,
  type EndReason,
  type EventKind,
  type EventRow,
  findLastSession,
  hastenWait,
  listDeliveredMessages,
  listLatestLoopRuns,
  listOpenWaits,
  listPendingEvents,
  listRunsInPhase,
  type OpenWait,
  type RunOutcome,
  type RunPhase,
  type RunRow,
  type SessionRow,
  type WaitCause,
} from "./dispatcher-store.js";
import { findSessionLog } from "./session-log.js";
import { dispatcherLockPath, requireDispatcher } from "./start-place.js";
import { describeFailure } from "./turn-message.js";
import { describeHold, describeWait, isHeldBack, runTarget, type WaitState } from "./turn-wait.js";

/** The attempts of a wait that the text of the status lists. */
const SHOWN_ATTEMPTS = 5;

/** The document of `dispatcher status --json`. Each date is an ISO text there. */
export interface DispatcherStatus {
  id: string;
  startPath: string;
  /** Null when no supervisor runs. */
  supervisorPid: number | null;
  /** The open session, else the last one; null before the first turn. */
  session: SessionStatus | null;
  /** The running turn, else the last one; null when no session record can be read. */
  lastTurn: TurnStatus | null;
  /** The open waits: the retry of a failed turn, and one for each usage limit. */
  waits: WaitStatus[];
  /** The latest run of each ticket of the loop. */
  tickets: RunStatus[];
  queuedRuns: RunStatus[];
  runningRuns: RunStatus[];
  pendingEvents: EventStatus[];
  /** The messages that the turns of the loop received, the request first. */
  messages: EventStatus[];
}

export interface SessionStatus {
  id: number;
  sessionId: string | null;
  profile: string | null;
  turns: number;
  contextTokens: number | null;
  /** Null for an open session, as `endedAt`. */
  endReason: EndReason | null;
  startedAt: Date;
  endedAt: Date | null;
  /** The path of its log; null without one. */
  log: string | null;
}

export interface TurnStatus {
  status: SessionFrontmatter["status"];
  startedAt: Date;
  /** Null for a running turn. */
  endedAt: Date | null;
  /** Null unless the turn failed. */
  failure: string | null;
  sessionFile: string;
}

/** A wait as the supervisor recorded it. */
export interface WaitStatus {
  cause: WaitCause;
  /** The failure that opened the wait. */
  reason: string;
  /** What a usage limit refuses. Null for the built-in profile, and for the retry of a turn. */
  profile: string | null;
  /** Null for the default model, and for the retry of a turn. */
  model: string | null;
  startedAt: Date;
  /** The reset of the usage limit that the harness last announced as data. */
  resetsAt: Date | null;
  /** Null when none is planned: an attempt runs, or no supervisor runs. */
  nextAttemptAt: Date | null;
  /** Oldest first. */
  attempts: AttemptStatus[];
}

export interface AttemptStatus {
  kind: AttemptKind;
  result: AttemptResult;
  /** Null for an attempt that passed. */
  reason: string | null;
  attemptedAt: Date;
}

export interface RunStatus {
  id: number;
  ticket: string;
  /** The session of the assistant; null for a new assistant until its run ends. */
  sessionId: string | null;
  resumed: boolean;
  /** The run options as given, null when absent. */
  profile: string | null;
  model: string | null;
  effort: string | null;
  meta: string | null;
  phase: RunPhase;
  /** Queued, and held until the usage limit of its profile and model is lifted. */
  held: boolean;
  /** What the run gets, given or not; null for the built-in profile and the default model. */
  resolvedProfile: string | null;
  resolvedModel: string | null;
  outcome: RunOutcome | null;
  sessionFile: string | null;
}

export interface EventStatus {
  id: number;
  kind: EventKind;
  body: string;
  createdAt: Date;
}

export async function showStatus(ctx: CommandContext, json: boolean): Promise<void> {
  const status = await withStoreDatabase(ctx.home, (database) => readStatus(ctx, database));
  ctx.stdout.write(
    json ? `${JSON.stringify(status, undefined, 2)}\n` : renderStatus(status, ctx.form),
  );
}

function readStatus(ctx: CommandContext, database: SqliteDatabase): DispatcherStatus {
  const { id, startPath } = requireDispatcher(ctx, database);
  const session = findLastSession(database, id);
  const lastTurn = listTurns(ctx, id, startPath).at(0);
  const waits = listOpenWaits(database, id);
  const toStatus = (run: RunRow) =>
    toRunStatus(run, run.phase === "queued" && isHeldBack(waits, runTarget(run)));
  return {
    id,
    startPath,
    supervisorPid: supervisorPid(ctx, id) ?? null,
    session: session === undefined ? null : toSessionStatus(ctx, session),
    lastTurn: lastTurn === undefined ? null : toTurnStatus(lastTurn),
    waits: waits.map(toWaitStatus),
    tickets: listLatestLoopRuns(database, id).map(toStatus),
    queuedRuns: listRunsInPhase(database, id, "queued").map(toStatus),
    runningRuns: listRunsInPhase(database, id, "running").map(toStatus),
    pendingEvents: listPendingEvents(database, id).map(toEventStatus),
    messages: listDeliveredMessages(database, id).map(toEventStatus),
  };
}

function supervisorPid(ctx: CommandContext, dispatcherId: string): number | undefined {
  return liveLockHolder(dispatcherLockPath(ctx.home, dispatcherId))?.pid;
}

/** The session records of the turns, newest first. */
function listTurns(ctx: CommandContext, dispatcherId: string, startPath: string): SessionRecord[] {
  try {
    const { path } = resolveProjectLayout(startPath, ctx.home).locations._sessions;
    return listSessionRecords(path, readMachineId(ctx.home))
      .filter(({ frontmatter }) => frontmatter.assistantId === dispatcherId)
      .sort((a, b) => b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt));
  } catch {
    // Such as an invalid settings file: the rest of the status does not depend on it.
    return [];
  }
}

function toTurnStatus({ path, frontmatter }: SessionRecord): TurnStatus {
  const { status, startedAt, endedAt } = frontmatter;
  return {
    status,
    startedAt: new Date(startedAt),
    endedAt: endedAt === null ? null : new Date(endedAt),
    failure: status === "failed" ? describeFailure(readCompletion(path)) : null,
    sessionFile: path,
  };
}

function toWaitStatus(wait: OpenWait): WaitStatus {
  return {
    cause: wait.cause,
    reason: wait.reason,
    profile: wait.profile ?? null,
    model: wait.model ?? null,
    startedAt: wait.startedAt,
    resetsAt: wait.resetsAt ?? null,
    nextAttemptAt: wait.nextAttemptAt ?? null,
    attempts: wait.attempts.map(({ kind, result, reason, attemptedAt }) => ({
      kind,
      result,
      reason: reason ?? null,
      attemptedAt,
    })),
  };
}

function toSessionStatus({ home }: CommandContext, session: SessionRow): SessionStatus {
  return {
    id: session.id,
    sessionId: session.sessionId ?? null,
    profile: session.profile ?? null,
    turns: session.turns,
    contextTokens: session.contextTokens ?? null,
    endReason: session.endReason ?? null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? null,
    log: findSessionLog(home, session) ?? null,
  };
}

function toRunStatus(run: RunRow, held: boolean): RunStatus {
  return {
    id: run.id,
    ticket: run.ticket,
    sessionId: run.assistantSessionId ?? null,
    resumed: run.resumed,
    profile: run.profile ?? null,
    model: run.model ?? null,
    effort: run.effort ?? null,
    meta: run.meta ?? null,
    phase: run.phase,
    held,
    resolvedProfile: run.resolvedProfile ?? null,
    resolvedModel: run.resolvedModel ?? null,
    outcome: run.outcome ?? null,
    sessionFile: run.sessionFile === undefined ? null : currentSessionPath(run.sessionFile),
  };
}

function toEventStatus({ id, kind, body, createdAt }: EventRow): EventStatus {
  return { id, kind, body, createdAt };
}

function renderStatus(status: DispatcherStatus, form: string): string {
  const { id, startPath, supervisorPid: pid, session, lastTurn, messages } = status;
  // A supervisor that was killed left its attempts planned.
  const unplanned = pid === null ? `at the next \`${form} dispatcher run\`` : "now";
  const waits = status.waits.map((wait) => toWaitState(wait, pid !== null));
  const lines = [
    `Dispatcher ${id} of ${startPath}`,
    pid === null ? "Supervisor: not running" : `Supervisor: running, pid ${pid}`,
    `Session: ${session === null ? "none" : describeSession(session)}`,
    `Log: ${session?.log ?? "none"}`,
    `Last turn: ${lastTurn === null ? "no record" : describeTurn(lastTurn)}`,
    ...waits.flatMap((wait, index) => renderWait(wait, status.waits[index], unplanned)),
    ...section("Tickets", status.tickets.map(describeTicket)),
    ...section("Queued runs", status.queuedRuns.map(describeQueuedRun)),
    ...section("Running runs", status.runningRuns.map(describeRun)),
    ...section("Pending events", status.pendingEvents.map(describeEvent)),
    `Messages received in this loop:${messages.length === 0 ? " none" : ""}`,
    ...messages.map(renderMessage),
  ];
  return `${lines.join("\n")}\n`;
}

function section(title: string, items: string[]): string[] {
  if (items.length === 0) return [`${title}: none`];
  return [`${title}:`, ...items.map((item) => `  ${item}`)];
}

function describeSession(session: SessionStatus): string {
  return [
    `${session.id} (${session.sessionId ?? "no session ID yet"})`,
    session.endReason === null ? "open" : `ended: ${session.endReason}`,
    `turns: ${session.turns}`,
    `contextTokens: ${session.contextTokens ?? "unknown"}`,
  ].join(", ");
}

function describeTurn({ status, startedAt, endedAt, failure, sessionFile }: TurnStatus): string {
  return [
    endedAt === null
      ? `${status} since ${formatLocalTimestamp(startedAt)}`
      : `${status} at ${formatLocalTimestamp(endedAt)}`,
    ...(failure === null ? [] : [failure]),
    sessionFile,
  ].join(", ");
}

function toWaitState(wait: WaitStatus, running: boolean): WaitState {
  return {
    ...wait,
    profile: wait.profile ?? undefined,
    model: wait.model ?? undefined,
    resetsAt: wait.resetsAt ?? undefined,
    nextAttemptAt: running ? (wait.nextAttemptAt ?? undefined) : undefined,
  };
}

function renderWait(
  wait: WaitState,
  { reason, attempts }: WaitStatus,
  unplanned: string,
): string[] {
  const shown = attempts.slice(-SHOWN_ATTEMPTS);
  const title =
    shown.length < attempts.length
      ? `Attempts of the wait, the last ${shown.length} of ${attempts.length}`
      : "Attempts of the wait";
  return [
    `Wait: ${describeWait(wait, unplanned)}, after ${reason}`,
    ...section(title, shown.map(describeAttempt)),
  ];
}

function describeAttempt({ kind, result, reason, attemptedAt }: AttemptStatus): string {
  const outcome = `${formatLocalTimestamp(attemptedAt, "second")} ${kind} ${result}`;
  return reason === null ? outcome : `${outcome}, ${reason}`;
}

function describeTicket(run: RunStatus): string {
  return `${run.ticket}: ${run.outcome ?? run.phase}, ${describeSessionOf(run)}`;
}

function describeQueuedRun(run: RunStatus): string {
  const target = {
    profile: run.resolvedProfile ?? undefined,
    model: run.resolvedModel ?? undefined,
  };
  return run.held ? `${describeRun(run)}, ${describeHold(target)}` : describeRun(run);
}

function describeRun(run: RunStatus): string {
  const { profile, model, effort } = run;
  const options = Object.entries({ profile, model, effort }).flatMap(([name, value]) =>
    value === null ? [] : [`${name} ${value}`],
  );
  return [`run ${run.id}: ticket ${run.ticket}`, ...options, describeSessionOf(run)].join(", ");
}

function describeSessionOf({ sessionId, sessionFile }: RunStatus): string {
  const session = sessionId === null ? "no session ID yet" : `session ${sessionId}`;
  return sessionFile === null ? session : `${session}, ${sessionFile}`;
}

/** The number of an event, its kind and its first line. */
export function describeEvent({
  id,
  kind,
  body,
}: Pick<EventStatus, "id" | "kind" | "body">): string {
  const [firstLine] = body.trimStart().split("\n", 1);
  return `${id} ${kind}: ${escapeControlCharacters(firstLine.trimEnd())}`;
}

function renderMessage({ id, body, createdAt }: EventStatus): string {
  return `\n--- Message ${id}, ${createdAt.toISOString()} ---\n${body.trimEnd()}`;
}

export async function sendMessage(ctx: CommandContext, message: string): Promise<void> {
  await withStoreDatabase(ctx.home, (database) => {
    const { id } = requireDispatcher(ctx, database);
    const event = addEvent(database, id, "message", message);
    ctx.stdout.write(`Message ${event} queued for the next turn.\n`);
    if (supervisorPid(ctx, id) === undefined) {
      ctx.stdout.write(
        `No supervisor runs: the message waits for the next \`${ctx.form} dispatcher run\`.\n`,
      );
      return;
    }
    // The message may tell that the cause of a wait is repaired.
    hastenWait(database, id, new Date(Date.now()));
  });
}
