import { assistantIdentityKey } from "../caller-identity.js";
import { currentSessionPath } from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import { formatLocalTimestamp } from "../format.js";
import {
  countReceivableMessages,
  listWaitingMessages,
  type MessageRow,
  type SourceKind,
} from "../message/message-store.js";
import { describeSource } from "../message/render-message.js";
import { escapeControlCharacters } from "../project/format.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  type AttemptKind,
  type AttemptResult,
  type EndReason,
  type EventKind,
  type EventRow,
  findLastSession,
  listDeliveredMessages,
  listLatestLoopRuns,
  listOpenWaits,
  listPendingEvents,
  listRunsInPhase,
  type RunOutcome,
  type RunPhase,
  type RunRow,
  type SessionRow,
  type WaitCause,
  type WaitWithAttempts,
} from "./dispatcher-store.js";
import { findSessionLog } from "./session-log.js";
import { requireDispatcher, supervisorPid } from "./start-place.js";
import { describeHold, describeWait, isHeldBack, runTarget, type WaitState } from "./turn-wait.js";

/** The attempts of a wait that the text of the status lists. */
const SHOWN_ATTEMPTS = 5;

/** The document of `dispatcher status --json`. Each date is an ISO text there. */
export interface DispatcherStatus {
  id: string;
  startPath: string;
  /** The path of the AlignFirst home that holds the dispatcher. */
  alignfirstHome: string;
  /** Null when no supervisor runs. */
  supervisorPid: number | null;
  /** The open session, else the last one; null before the first turn. */
  session: SessionStatus | null;
  /** The open waits: the retry of a failed turn, and one for each usage limit. */
  waits: WaitStatus[];
  /** The latest run of each ticket of the loop. */
  tickets: RunStatus[];
  queuedRuns: RunStatus[];
  runningRuns: RunStatus[];
  pendingEvents: EventStatus[];
  /** The messages of the inbox that no turn has taken, oldest first. */
  unreadMessages: UnreadMessageStatus[];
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
  /** The reset of the usage limit that the harness last announced. */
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
  /** The session of the assistant; null for a new assistant until its run ends or is held. */
  sessionId: string | null;
  /** The assistant ID of the run. Null until the run has ended with a session. */
  assistantId: string | null;
  /**
   * The messages that wait unread for `assistant:<assistantId>`, counted when the status is read,
   * whoever sent them. Null while `assistantId` is null.
   */
  unreadMessages: number | null;
  /**
   * Those of `unreadMessages` that already waited when the run started: its assistant read none
   * during the run. Null while `assistantId` is null.
   */
  missedMessages: number | null;
  /** The dispatcher queued a resume. */
  resumed: boolean;
  /** When the run was queued. A run that a usage limit returns to the queue keeps it. */
  requestedAt: Date;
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

/** A message without its text, which a turn alone delivers. */
export interface UnreadMessageStatus {
  id: number;
  source: SourceStatus;
  createdAt: Date;
}

export interface SourceStatus {
  kind: SourceKind;
  /** Null for a sender without an address. */
  address: string | null;
  project: string | null;
  ticket: string | null;
}

export async function showStatus(ctx: CommandContext, json: boolean): Promise<void> {
  const status = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    readStatus(ctx, database),
  );
  ctx.stdout.write(
    json ? `${JSON.stringify(status, undefined, 2)}\n` : renderStatus(status, ctx.form),
  );
}

function readStatus(ctx: CommandContext, database: SqliteDatabase): DispatcherStatus {
  const { id, startPath } = requireDispatcher(ctx, database);
  const session = findLastSession(database, id);
  const pid = supervisorPid(ctx.alignfirstHome, id);
  const waits = listOpenWaits(database, id).flatMap((wait) =>
    pid === undefined ? withoutSupervisor(wait) : wait,
  );
  const now = new Date(Date.now());
  const toStatus = (run: RunRow) =>
    toRunStatus(
      run,
      run.phase === "queued" && isHeldBack(waits, runTarget(run)),
      countUnreadMessages(database, run, now),
    );
  return {
    id,
    startPath,
    alignfirstHome: ctx.alignfirstHome.path,
    supervisorPid: pid ?? null,
    session: session === undefined ? null : toSessionStatus(ctx, session),
    waits: waits.map(toWaitStatus),
    tickets: listLatestLoopRuns(database, id).map(toStatus),
    queuedRuns: listRunsInPhase(database, id, "queued").map(toStatus),
    runningRuns: listRunsInPhase(database, id, "running").map(toStatus),
    pendingEvents: listPendingEvents(database, id).map(toEventStatus),
    unreadMessages: listWaitingMessages(database, assistantIdentityKey(id)).map(toUnreadStatus),
    messages: listDeliveredMessages(database, id).map(toEventStatus),
  };
}

// A supervisor that was killed left its waits as they were. The retries of a turn ended with it.
function withoutSupervisor(wait: WaitWithAttempts): WaitWithAttempts[] {
  return wait.cause === "failed_turn" ? [] : [{ ...wait, nextAttemptAt: undefined }];
}

function toWaitStatus(wait: WaitWithAttempts): WaitStatus {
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

function toSessionStatus({ alignfirstHome }: CommandContext, session: SessionRow): SessionStatus {
  return {
    id: session.id,
    sessionId: session.sessionId ?? null,
    profile: session.profile ?? null,
    turns: session.turns,
    contextTokens: session.contextTokens ?? null,
    endReason: session.endReason ?? null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? null,
    log: findSessionLog(alignfirstHome, session) ?? null,
  };
}

interface UnreadCount {
  unread: number;
  /** Those that already waited when the run started. */
  missed: number;
}

// The messages that the assistant of an ended run left unread. Nothing takes them: the resumed
// assistant reads them from its own inbox. Every resume message asks for a check, and a check
// prints every message that waits: one that waited through a whole run shows a check that failed
// or was not made. A message of the second of the start counts as new: the next run settles it.
function countUnreadMessages(
  database: SqliteDatabase,
  { assistantId, startedAt }: RunRow,
  now: Date,
): UnreadCount | undefined {
  if (assistantId === undefined) return;
  const address = assistantIdentityKey(assistantId);
  return {
    unread: countReceivableMessages(database, address, now),
    missed:
      startedAt === undefined ? 0 : countReceivableMessages(database, address, now, startedAt),
  };
}

function toRunStatus(run: RunRow, held: boolean, count: UnreadCount | undefined): RunStatus {
  return {
    id: run.id,
    ticket: run.ticket,
    sessionId: run.assistantSessionId ?? null,
    assistantId: run.assistantId ?? null,
    unreadMessages: count?.unread ?? null,
    missedMessages: count?.missed ?? null,
    resumed: run.resumed,
    requestedAt: run.requestedAt,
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

function toUnreadStatus({ id, source, createdAt }: MessageRow): UnreadMessageStatus {
  const { kind, address, project, ticket } = source;
  return {
    id,
    source: {
      kind,
      address: address ?? null,
      project: project ?? null,
      ticket: ticket ?? null,
    },
    createdAt,
  };
}

function renderStatus(status: DispatcherStatus, form: string): string {
  const { id, startPath, supervisorPid: pid, session, messages } = status;
  const unplanned = pid === null ? `at the next \`${form} dispatcher run\`` : "due";
  const lines = [
    `Dispatcher ${id} of ${startPath}`,
    `AlignFirst home: ${status.alignfirstHome}`,
    pid === null ? "Supervisor: not running" : `Supervisor: running, pid ${pid}`,
    `Session: ${session === null ? "none" : describeSession(session)}`,
    `Log: ${session?.log ?? "none"}`,
    ...status.waits.flatMap((wait) => renderWait(wait, unplanned)),
    ...section("Tickets", status.tickets.map(describeTicket)),
    ...section("Queued runs", status.queuedRuns.map(describeQueuedRun)),
    ...section("Running runs", status.runningRuns.map(describeRun)),
    ...section("Pending events", status.pendingEvents.map(describeEvent)),
    ...section("Unread messages", status.unreadMessages.map(describeUnread)),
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

function renderWait(wait: WaitStatus, unplanned: string): string[] {
  const { reason, attempts } = wait;
  const shown = attempts.slice(-SHOWN_ATTEMPTS);
  const title =
    shown.length < attempts.length
      ? `Attempts of the wait, the last ${shown.length} of ${attempts.length}`
      : "Attempts of the wait";
  return [
    `Wait: ${describeWait(toWaitState(wait), unplanned)}, after ${reason}`,
    ...section(title, shown.map(describeAttempt)),
  ];
}

function toWaitState(wait: WaitStatus): WaitState {
  return {
    ...wait,
    profile: wait.profile ?? undefined,
    model: wait.model ?? undefined,
    resetsAt: wait.resetsAt ?? undefined,
    nextAttemptAt: wait.nextAttemptAt ?? undefined,
  };
}

function describeAttempt({ kind, result, reason, attemptedAt }: AttemptStatus): string {
  const outcome = `${formatLocalTimestamp(attemptedAt, "second")} ${kind} ${result}`;
  return reason === null ? outcome : `${outcome}, ${reason}`;
}

// The dispatcher guide compares the number and the queue time with those of an event, and resumes
// an assistant that left messages unread, unless the run missed some: a resume would miss them too.
function describeTicket(run: RunStatus): string {
  const lastRun = `run ${run.id} (queued ${run.requestedAt.toISOString()})`;
  const line = `${run.ticket}: ${lastRun}, ${run.outcome ?? run.phase}, ${describeSessionOf(run)}`;
  const unread = run.unreadMessages ?? 0;
  if (unread === 0) return line;
  const count = `${line}, ${unread} unread ${unread === 1 ? "message" : "messages"}`;
  const missed = run.missedMessages ?? 0;
  return missed === 0 ? count : `${count}, ${missed} from before the run`;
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

function describeUnread({ id, source, createdAt }: UnreadMessageStatus): string {
  const sender = describeSource({
    kind: source.kind,
    address: source.address ?? undefined,
    project: source.project ?? undefined,
    ticket: source.ticket ?? undefined,
  });
  return `message ${id}: ${createdAt.toISOString()}, from ${sender}`;
}

// A body from the inbox has its own header, with the number of the message.
function renderMessage({ id, body, createdAt }: EventStatus): string {
  return `\n--- Event ${id}, ${createdAt.toISOString()} ---\n${body.trimEnd()}`;
}
