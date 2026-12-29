import { randomBytes } from "node:crypto";

import { assistantIdentityKey } from "../caller-identity.js";
import {
  discussionClosure,
  listDiscussionsOf,
  otherSide,
  takeMessages,
} from "../message/message-store.js";
import { describeClosure, renderMessage } from "../message/render-message.js";
import { formatStoreTimestamp, inTransaction } from "../store/database.js";
import { columnReaders, mapRow, optional, type StoreRow } from "../store/rows.js";
import type { SqliteDatabase } from "../store/sqlite.js";

/** The outcomes that a report states. */
export const REPORTED_OUTCOMES = ["done", "waiting", "failed"] as const;
const END_REASONS = ["context", "stopped", "failed", "done"] as const;
const RUN_PHASES = ["queued", "running", "ended"] as const;
const RUN_OUTCOMES = [...REPORTED_OUTCOMES, "interrupted"] as const;
const EVENT_KINDS = ["assistant", "watch", "message", "discussion"] as const;
const WAIT_CAUSES = ["failed_turn", "usage_limit"] as const;
const WAIT_END_REASONS = ["passed", "gave_up", "stopped"] as const;
const ATTEMPT_KINDS = ["probe", "turn", "run"] as const;
const ATTEMPT_RESULTS = ["passed", "refused", "failed"] as const;
const RETENTION_DAYS = 90;
const RETENTION = `-${RETENTION_DAYS} days`;
const { text, integer, timestamp, oneOf } = columnReaders("dispatcher");

// The loop of the last session: the sessions after the previous `done` end. Its parameter is the
// dispatcher ID, three times.
const LOOP_SESSIONS = `SELECT id FROM dispatcher_session
  WHERE dispatcher_id = ? AND id > COALESCE((
    SELECT MAX(id) FROM dispatcher_session
    WHERE dispatcher_id = ? AND end_reason = 'done'
      AND id < (SELECT MAX(id) FROM dispatcher_session WHERE dispatcher_id = ?)
  ), 0)`;

export type EndReason = (typeof END_REASONS)[number];
export type RunPhase = (typeof RUN_PHASES)[number];
export type ReportedOutcome = (typeof REPORTED_OUTCOMES)[number];
export type RunOutcome = (typeof RUN_OUTCOMES)[number];
export type EventKind = (typeof EVENT_KINDS)[number];
export type WaitCause = (typeof WAIT_CAUSES)[number];
export type WaitEndReason = (typeof WAIT_END_REASONS)[number];
export type AttemptKind = (typeof ATTEMPT_KINDS)[number];
export type AttemptResult = (typeof ATTEMPT_RESULTS)[number];

export interface DispatcherRow {
  id: string;
  startPath: string;
}

export interface SessionRow {
  id: number;
  dispatcherId: string;
  sessionId: string | undefined;
  profile: string | undefined;
  turns: number;
  contextTokens: number | undefined;
  endReason: EndReason | undefined;
  startedAt: Date;
  endedAt: Date | undefined;
}

export interface RunRow {
  id: number;
  dispatcherSessionId: number;
  ticket: string;
  /** The session that the run resumes, then the one it had. */
  assistantSessionId: string | undefined;
  /** The assistant ID of the run. Undefined until the run has ended with a session. */
  assistantId: string | undefined;
  /** The dispatcher queued a resume. */
  resumed: boolean;
  prompt: string;
  profile: string | undefined;
  /** The profile that the run gets, given or not. Undefined for the built-in one of the harness. */
  resolvedProfile: string | undefined;
  model: string | undefined;
  /** The model that the run gets, given or not. Undefined for the default one of the harness. */
  resolvedModel: string | undefined;
  effort: string | undefined;
  meta: string | undefined;
  phase: RunPhase;
  outcome: RunOutcome | undefined;
  // Absolute, as the child printed it: `completedSessionPath` gives the path of an ended run.
  sessionFile: string | undefined;
  requestedAt: Date;
  startedAt: Date | undefined;
  endedAt: Date | undefined;
}

export interface EventRow {
  id: number;
  kind: EventKind;
  body: string;
  // The session that received the event; undefined while it is pending.
  dispatcherSessionId: number | undefined;
  createdAt: Date;
}

/**
 * A wait of the supervisor. `failed_turn` retries the turn of the dispatcher, and at most one is
 * open. `usage_limit` probes a profile and a model that a usage limit refuses, and at most one is
 * open for each pair.
 */
export interface WaitRow {
  id: number;
  cause: WaitCause;
  /** The failure that opened the wait. */
  reason: string;
  /** The refused profile. Undefined for the built-in one of the harness, and for `failed_turn`. */
  profile: string | undefined;
  /** The refused model. Undefined for the default one of the harness, and for `failed_turn`. */
  model: string | undefined;
  /** The reset of the usage limit that the harness last announced. */
  resetsAt: Date | undefined;
  /** Undefined when none is planned: an attempt runs, no supervisor runs, or the wait has ended. */
  nextAttemptAt: Date | undefined;
  /**
   * `passed` once an attempt has passed, `gave_up` after the last attempt, `stopped` when the
   * supervisor ended during the retries.
   */
  endReason: WaitEndReason | undefined;
  startedAt: Date;
  endedAt: Date | undefined;
}

export interface WaitWithAttempts extends WaitRow {
  /** Oldest first. */
  attempts: AttemptRow[];
}

export interface AttemptRow {
  id: number;
  /** A probe of the usage limit, a turn of the dispatcher, or the run of an assistant. */
  kind: AttemptKind;
  /** `refused` by a usage limit, `failed` for any other reason. */
  result: AttemptResult;
  /** Undefined for an attempt that passed. */
  reason: string | undefined;
  attemptedAt: Date;
}

export function findDispatcher(
  database: SqliteDatabase,
  startPath: string,
): DispatcherRow | undefined {
  return mapRow(
    database.get("SELECT * FROM dispatcher WHERE start_path = ?", startPath),
    toDispatcherRow,
  );
}

export function readDispatcher(database: SqliteDatabase, id: string): DispatcherRow | undefined {
  return mapRow(database.get("SELECT * FROM dispatcher WHERE id = ?", id), toDispatcherRow);
}

/** Every dispatcher of the store, by start place. */
export function listDispatchers(database: SqliteDatabase): DispatcherRow[] {
  return database.all("SELECT * FROM dispatcher ORDER BY start_path").map(toDispatcherRow);
}

/** The dispatcher of a start place, created at its first run. */
export function ensureDispatcher(database: SqliteDatabase, startPath: string): DispatcherRow {
  database.run(
    "INSERT INTO dispatcher (id, start_path) VALUES (?, ?) ON CONFLICT (start_path) DO NOTHING",
    randomBytes(4).toString("hex"),
    startPath,
  );
  const dispatcher = findDispatcher(database, startPath);
  if (dispatcher === undefined) throw new Error(`Error: no dispatcher stored for ${startPath}.`);
  return dispatcher;
}

/** Opens a session of the dispatcher; returns its row ID. `profile` is that of `dispatcher run`. */
export function openSession(
  database: SqliteDatabase,
  dispatcherId: string,
  profile: string | undefined,
): number {
  return database.run(
    "INSERT INTO dispatcher_session (dispatcher_id, profile) VALUES (?, ?)",
    dispatcherId,
    profile ?? null,
  ).lastInsertRowid;
}

export function readSession(database: SqliteDatabase, id: number): SessionRow | undefined {
  return mapRow(database.get("SELECT * FROM dispatcher_session WHERE id = ?", id), toSessionRow);
}

export function findOpenSession(
  database: SqliteDatabase,
  dispatcherId: string,
): SessionRow | undefined {
  return mapRow(
    database.get(
      "SELECT * FROM dispatcher_session WHERE dispatcher_id = ? AND ended_at IS NULL " +
        "ORDER BY id DESC LIMIT 1",
      dispatcherId,
    ),
    toSessionRow,
  );
}

export function findLastSession(
  database: SqliteDatabase,
  dispatcherId: string,
): SessionRow | undefined {
  return mapRow(
    database.get(
      "SELECT * FROM dispatcher_session WHERE dispatcher_id = ? ORDER BY id DESC LIMIT 1",
      dispatcherId,
    ),
    toSessionRow,
  );
}

/** Every session of the dispatcher, oldest first. */
export function listSessions(database: SqliteDatabase, dispatcherId: string): SessionRow[] {
  return database
    .all("SELECT * FROM dispatcher_session WHERE dispatcher_id = ? ORDER BY id", dispatcherId)
    .map(toSessionRow);
}

/** The sessions of the loop that holds the last session, oldest first. */
export function listLoopSessions(database: SqliteDatabase, dispatcherId: string): SessionRow[] {
  return database
    .all(
      `SELECT * FROM dispatcher_session WHERE id IN (${LOOP_SESSIONS}) ORDER BY id`,
      ...loopParameters(dispatcherId),
    )
    .map(toSessionRow);
}

function loopParameters(dispatcherId: string): string[] {
  return [dispatcherId, dispatcherId, dispatcherId];
}

export interface SucceededTurn {
  sessionId: string | undefined;
  contextTokens: number | undefined;
  /** The events that the message of the turn carried. */
  eventIds: number[];
  endedAt: Date;
}

/** Records a turn that succeeded. Marks its events as delivered, and their messages as read. */
export function recordTurn(database: SqliteDatabase, id: number, turn: SucceededTurn): void {
  inTransaction(database, () => {
    database.run(
      "UPDATE dispatcher_session SET session_id = COALESCE(?, session_id), turns = turns + 1, " +
        "context_tokens = ? WHERE id = ?",
      turn.sessionId ?? null,
      turn.contextTokens ?? null,
      id,
    );
    for (const eventId of turn.eventIds) {
      database.run(
        "UPDATE dispatcher_event SET dispatcher_session_id = ? WHERE id = ?",
        id,
        eventId,
      );
      database.run(
        "UPDATE message SET read_at = ? " +
          "WHERE id = (SELECT message_id FROM dispatcher_event WHERE id = ?)",
        formatStoreTimestamp(turn.endedAt),
        eventId,
      );
    }
  });
}

export function endSession(database: SqliteDatabase, id: number, reason: EndReason): void {
  database.run(
    "UPDATE dispatcher_session SET end_reason = ?, ended_at = CURRENT_TIMESTAMP WHERE id = ?",
    reason,
    id,
  );
}

export interface NewRun {
  dispatcherSessionId: number;
  ticket: string;
  prompt: string;
  profile?: string;
  resolvedProfile?: string;
  model?: string;
  resolvedModel?: string;
  effort?: string;
  meta?: string;
  /** The session to resume. Absent for a new assistant. */
  resume?: string;
}

/** Queues a run; returns its row ID. */
export function queueRun(database: SqliteDatabase, run: NewRun): number {
  return database.run(
    "INSERT INTO dispatcher_run (dispatcher_session_id, ticket, assistant_session_id, resumed, " +
      "prompt, profile, resolved_profile, model, resolved_model, effort, meta, phase) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')",
    run.dispatcherSessionId,
    run.ticket,
    run.resume ?? null,
    run.resume === undefined ? 0 : 1,
    run.prompt,
    run.profile ?? null,
    run.resolvedProfile ?? null,
    run.model ?? null,
    run.resolvedModel ?? null,
    run.effort ?? null,
    run.meta ?? null,
  ).lastInsertRowid;
}

export function readRun(database: SqliteDatabase, id: number): RunRow | undefined {
  return mapRow(database.get("SELECT * FROM dispatcher_run WHERE id = ?", id), toRunRow);
}

/** Every run of the dispatcher, in the order of the requests. */
export function listRuns(database: SqliteDatabase, dispatcherId: string): RunRow[] {
  return database
    .all(
      "SELECT * FROM dispatcher_run WHERE dispatcher_session_id IN " +
        "(SELECT id FROM dispatcher_session WHERE dispatcher_id = ?) ORDER BY id",
      dispatcherId,
    )
    .map(toRunRow);
}

/** The runs of the dispatcher in a phase, in the order of the requests, whatever their loop. */
export function listRunsInPhase(
  database: SqliteDatabase,
  dispatcherId: string,
  phase: RunPhase,
): RunRow[] {
  return database
    .all(
      "SELECT * FROM dispatcher_run WHERE phase = ? AND dispatcher_session_id IN " +
        "(SELECT id FROM dispatcher_session WHERE dispatcher_id = ?) ORDER BY id",
      phase,
      dispatcherId,
    )
    .map(toRunRow);
}

/** The latest run of each ticket of the loop, in the order of the requests. */
export function listLatestLoopRuns(database: SqliteDatabase, dispatcherId: string): RunRow[] {
  return database
    .all(
      `SELECT * FROM dispatcher_run WHERE id IN (
        SELECT MAX(id) FROM dispatcher_run WHERE dispatcher_session_id IN (${LOOP_SESSIONS})
        GROUP BY ticket
      ) ORDER BY id`,
      ...loopParameters(dispatcherId),
    )
    .map(toRunRow);
}

export function startRun(database: SqliteDatabase, id: number): void {
  database.run(
    "UPDATE dispatcher_run SET phase = 'running', started_at = CURRENT_TIMESTAMP WHERE id = ?",
    id,
  );
}

export function setRunSessionFile(database: SqliteDatabase, id: number, path: string): void {
  database.run("UPDATE dispatcher_run SET session_file = ? WHERE id = ?", path, id);
}

export interface RunEnd {
  outcome: RunOutcome;
  /** Undefined when the run got no session: the row keeps the one it resumed. */
  assistantSessionId: string | undefined;
  /** Undefined when the run got no session: the row keeps the one it has. */
  assistantId: string | undefined;
  /** The body of the `assistant` event that tells the end. */
  event: string;
}

/** Ends a run, and queues the event that tells its end to the dispatcher. */
export function endRun(
  database: SqliteDatabase,
  dispatcherId: string,
  id: number,
  { outcome, assistantSessionId, assistantId, event }: RunEnd,
): void {
  inTransaction(database, () => {
    database.run(
      "UPDATE dispatcher_run SET phase = 'ended', outcome = ?, ended_at = CURRENT_TIMESTAMP, " +
        "assistant_session_id = COALESCE(?, assistant_session_id), " +
        "assistant_id = COALESCE(?, assistant_id) WHERE id = ?",
      outcome,
      assistantSessionId ?? null,
      assistantId ?? null,
      id,
    );
    addEvent(database, dispatcherId, "assistant", event);
  });
}

/** What a run that returns to the queue starts with. */
export type RequeuedRun = Pick<RunRow, "assistantSessionId" | "prompt">;

/**
 * Returns to the queue a run that a usage limit refused: no event tells it to the dispatcher. The
 * run keeps its `requested_at`, which bounds the dispatcher's read of the ticket's comments: that
 * read must still cover the first attempt.
 */
export function requeueRun(
  database: SqliteDatabase,
  id: number,
  { assistantSessionId, prompt }: RequeuedRun,
): void {
  database.run(
    "UPDATE dispatcher_run SET phase = 'queued', assistant_session_id = ?, prompt = ?, " +
      "session_file = NULL, started_at = NULL WHERE id = ?",
    assistantSessionId ?? null,
    prompt,
    id,
  );
}

/** What an event from the inbox tells of. */
export interface EventLink {
  messageId?: number;
  discussionId?: number;
}

/** Adds a pending event; returns its number. */
export function addEvent(
  database: SqliteDatabase,
  dispatcherId: string,
  kind: EventKind,
  body: string,
  { messageId, discussionId }: EventLink = {},
): number {
  return database.run(
    "INSERT INTO dispatcher_event (dispatcher_id, kind, body, message_id, discussion_id) " +
      "VALUES (?, ?, ?, ?, ?)",
    dispatcherId,
    kind,
    body,
    messageId ?? null,
    discussionId ?? null,
  ).lastInsertRowid;
}

export interface TakeOptions {
  /** The command form of the CLI. */
  form: string;
  now: Date;
  /** The message that opens a loop when no other one does. Undefined once the loop has begun. */
  opening: string | undefined;
}

/**
 * Turns the waiting messages of the dispatcher into events as a turn starts, then the closures of
 * its discussions. Returns the pending events, which the turn carries. A closure alone opens no
 * turn: it waits for another event.
 */
export function takeInbox(
  database: SqliteDatabase,
  dispatcherId: string,
  { form, now, opening }: TakeOptions,
): EventRow[] {
  const address = assistantIdentityKey(dispatcherId);
  return inTransaction(database, () => {
    for (const taken of takeMessages(database, address, now)) {
      const body = renderMessage(taken, { form, now, watchCommands: false });
      addEvent(database, dispatcherId, "message", body, { messageId: taken.message.id });
    }
    const pending = listPendingEvents(database, dispatcherId);
    if (opening !== undefined && !pending.some(({ kind }) => kind === "message"))
      addEvent(database, dispatcherId, "message", opening);
    else if (pending.length === 0) return [];
    addClosureEvents(database, dispatcherId, address, now);
    return listPendingEvents(database, dispatcherId);
  });
}

// The events are pruned apart from the discussions: the event of an older closure may be gone.
function addClosureEvents(
  database: SqliteDatabase,
  dispatcherId: string,
  address: string,
  now: Date,
): void {
  const oldest = new Date(now.getTime() - RETENTION_DAYS * 24 * 3_600_000);
  for (const discussion of listDiscussionsOf(database, address)) {
    const { id } = discussion;
    const closure = discussionClosure(discussion, now);
    if (closure === undefined || closure.by === address || closure.at <= oldest) continue;
    const other = otherSide(discussion, address);
    if (other === undefined || hasClosureEvent(database, dispatcherId, id)) continue;
    const body = describeClosure(id, other, closure);
    addEvent(database, dispatcherId, "discussion", body, { discussionId: id });
  }
}

// The other side may be a dispatcher too, with an event of its own.
function hasClosureEvent(
  database: SqliteDatabase,
  dispatcherId: string,
  discussionId: number,
): boolean {
  const event = database.get(
    "SELECT id FROM dispatcher_event WHERE dispatcher_id = ? AND discussion_id = ?",
    dispatcherId,
    discussionId,
  );
  return event !== undefined;
}

export function listPendingEvents(database: SqliteDatabase, dispatcherId: string): EventRow[] {
  return database
    .all(
      "SELECT * FROM dispatcher_event WHERE dispatcher_id = ? AND dispatcher_session_id IS NULL " +
        "ORDER BY id",
      dispatcherId,
    )
    .map(toEventRow);
}

/** The messages that the turns of the loop received, the request first. */
export function listDeliveredMessages(database: SqliteDatabase, dispatcherId: string): EventRow[] {
  return database
    .all(
      "SELECT * FROM dispatcher_event WHERE kind = 'message' " +
        `AND dispatcher_session_id IN (${LOOP_SESSIONS}) ORDER BY id`,
      ...loopParameters(dispatcherId),
    )
    .map(toEventRow);
}

export interface NewWait {
  cause: WaitCause;
  reason: string;
  profile?: string;
  model?: string;
  startedAt: Date;
}

/** Opens a wait; returns its row ID. */
export function openWait(database: SqliteDatabase, dispatcherId: string, wait: NewWait): number {
  return database.run(
    "INSERT INTO dispatcher_wait (dispatcher_id, cause, reason, profile, model, started_at) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
    dispatcherId,
    wait.cause,
    wait.reason,
    wait.profile ?? null,
    wait.model ?? null,
    formatStoreTimestamp(wait.startedAt),
  ).lastInsertRowid;
}

/** The open waits, oldest first. */
export function listOpenWaits(database: SqliteDatabase, dispatcherId: string): WaitWithAttempts[] {
  return database
    .all(
      "SELECT * FROM dispatcher_wait WHERE dispatcher_id = ? AND ended_at IS NULL ORDER BY id",
      dispatcherId,
    )
    .map(toWaitRow)
    .map((wait) => ({ ...wait, attempts: listAttempts(database, wait.id) }));
}

export interface NewAttempt {
  kind: AttemptKind;
  result: AttemptResult;
  reason?: string;
  attemptedAt: Date;
}

export function recordAttempt(database: SqliteDatabase, waitId: number, attempt: NewAttempt): void {
  database.run(
    "INSERT INTO dispatcher_attempt (wait_id, kind, result, reason, attempted_at) " +
      "VALUES (?, ?, ?, ?, ?)",
    waitId,
    attempt.kind,
    attempt.result,
    attempt.reason ?? null,
    formatStoreTimestamp(attempt.attemptedAt),
  );
}

function listAttempts(database: SqliteDatabase, waitId: number): AttemptRow[] {
  return database
    .all("SELECT * FROM dispatcher_attempt WHERE wait_id = ? ORDER BY id", waitId)
    .map(toAttemptRow);
}

/** The last attempt at a turn that a wait recorded, whether the wait is open or ended. */
export function findLastTurnAttempt(
  database: SqliteDatabase,
  dispatcherId: string,
): AttemptRow | undefined {
  return mapRow(
    database.get(
      "SELECT * FROM dispatcher_attempt WHERE kind = 'turn' AND wait_id IN " +
        "(SELECT id FROM dispatcher_wait WHERE dispatcher_id = ?) ORDER BY id DESC LIMIT 1",
      dispatcherId,
    ),
    toAttemptRow,
  );
}

/** Plans the next attempt of a wait, with the reset that the harness last announced. */
export function planAttempt(
  database: SqliteDatabase,
  waitId: number,
  at: Date,
  resetsAt: Date | undefined,
): void {
  database.run(
    "UPDATE dispatcher_wait SET next_attempt_at = ?, resets_at = ? WHERE id = ?",
    formatStoreTimestamp(at),
    resetsAt === undefined ? null : formatStoreTimestamp(resetsAt),
    waitId,
  );
}

/** Records that the planned attempt of a wait has started. */
export function startAttempt(database: SqliteDatabase, waitId: number): void {
  database.run("UPDATE dispatcher_wait SET next_attempt_at = NULL WHERE id = ?", waitId);
}

/** Brings the next attempt of the open wait to `now`. */
export function hastenWait(database: SqliteDatabase, dispatcherId: string, now: Date): void {
  database.run(
    "UPDATE dispatcher_wait SET next_attempt_at = ? WHERE dispatcher_id = ? AND ended_at IS NULL",
    formatStoreTimestamp(now),
    dispatcherId,
  );
}

export function endWait(
  database: SqliteDatabase,
  waitId: number,
  reason: WaitEndReason,
  at: Date,
): void {
  database.run(
    "UPDATE dispatcher_wait SET end_reason = ?, ended_at = ?, next_attempt_at = NULL WHERE id = ?",
    reason,
    formatStoreTimestamp(at),
    waitId,
  );
}

/**
 * Records that the supervisor no longer attempts anything. The retries of a failed turn end with
 * it. A usage limit outlasts it: its wait stays open, without a planned attempt.
 */
export function suspendWait(database: SqliteDatabase, dispatcherId: string, at: Date): void {
  const open = "dispatcher_id = ? AND ended_at IS NULL";
  inTransaction(database, () => {
    database.run(`UPDATE dispatcher_wait SET next_attempt_at = NULL WHERE ${open}`, dispatcherId);
    database.run(
      "UPDATE dispatcher_wait SET end_reason = 'stopped', ended_at = ? " +
        `WHERE cause = 'failed_turn' AND ${open}`,
      formatStoreTimestamp(at),
      dispatcherId,
    );
  });
}

/**
 * Deletes the sessions ended more than 90 days ago, with their runs and their events, for every
 * dispatcher, and the waits ended since as long. The messages of an unfinished loop stay, with the
 * sessions that received them: they hold its request, which every fresh session reads. Returns the
 * deleted sessions.
 */
export function pruneDispatchers(
  database: SqliteDatabase,
): Pick<SessionRow, "id" | "dispatcherId">[] {
  const expired = "SELECT id FROM dispatcher_session WHERE ended_at < datetime('now', ?)";
  const expiredWaits = "SELECT id FROM dispatcher_wait WHERE ended_at < datetime('now', ?)";
  const finished =
    "SELECT session.id FROM dispatcher_session AS session JOIN dispatcher_session AS last " +
    "ON last.dispatcher_id = session.dispatcher_id AND last.id >= session.id " +
    "WHERE last.end_reason = 'done'";
  return inTransaction(database, () => {
    database.run(
      `DELETE FROM dispatcher_event WHERE dispatcher_session_id IN (${expired}) ` +
        `AND (kind <> 'message' OR dispatcher_session_id IN (${finished}))`,
      RETENTION,
    );
    database.run(
      `DELETE FROM dispatcher_run WHERE dispatcher_session_id IN (${expired})`,
      RETENTION,
    );
    const deleted = database.all(
      `DELETE FROM dispatcher_session WHERE id IN (${expired}) AND NOT EXISTS (` +
        "SELECT 1 FROM dispatcher_event WHERE dispatcher_session_id = dispatcher_session.id) " +
        "RETURNING id, dispatcher_id",
      RETENTION,
    );
    database.run(`DELETE FROM dispatcher_attempt WHERE wait_id IN (${expiredWaits})`, RETENTION);
    database.run(`DELETE FROM dispatcher_wait WHERE id IN (${expiredWaits})`, RETENTION);
    return deleted.map((row) => ({
      id: integer(row, "id"),
      dispatcherId: text(row, "dispatcher_id"),
    }));
  });
}

function toDispatcherRow(row: StoreRow): DispatcherRow {
  return { id: text(row, "id"), startPath: text(row, "start_path") };
}

function toSessionRow(row: StoreRow): SessionRow {
  return {
    id: integer(row, "id"),
    dispatcherId: text(row, "dispatcher_id"),
    sessionId: optional(row, "session_id", text),
    profile: optional(row, "profile", text),
    turns: integer(row, "turns"),
    contextTokens: optional(row, "context_tokens", integer),
    endReason: optional(row, "end_reason", oneOf(END_REASONS)),
    startedAt: timestamp(row, "started_at"),
    endedAt: optional(row, "ended_at", timestamp),
  };
}

function toRunRow(row: StoreRow): RunRow {
  return {
    id: integer(row, "id"),
    dispatcherSessionId: integer(row, "dispatcher_session_id"),
    ticket: text(row, "ticket"),
    assistantSessionId: optional(row, "assistant_session_id", text),
    assistantId: optional(row, "assistant_id", text),
    resumed: integer(row, "resumed") === 1,
    prompt: text(row, "prompt"),
    profile: optional(row, "profile", text),
    resolvedProfile: optional(row, "resolved_profile", text),
    model: optional(row, "model", text),
    resolvedModel: optional(row, "resolved_model", text),
    effort: optional(row, "effort", text),
    meta: optional(row, "meta", text),
    phase: oneOf(RUN_PHASES)(row, "phase"),
    outcome: optional(row, "outcome", oneOf(RUN_OUTCOMES)),
    sessionFile: optional(row, "session_file", text),
    requestedAt: timestamp(row, "requested_at"),
    startedAt: optional(row, "started_at", timestamp),
    endedAt: optional(row, "ended_at", timestamp),
  };
}

function toEventRow(row: StoreRow): EventRow {
  return {
    id: integer(row, "id"),
    kind: oneOf(EVENT_KINDS)(row, "kind"),
    body: text(row, "body"),
    dispatcherSessionId: optional(row, "dispatcher_session_id", integer),
    createdAt: timestamp(row, "created_at"),
  };
}

function toWaitRow(row: StoreRow): WaitRow {
  return {
    id: integer(row, "id"),
    cause: oneOf(WAIT_CAUSES)(row, "cause"),
    reason: text(row, "reason"),
    profile: optional(row, "profile", text),
    model: optional(row, "model", text),
    resetsAt: optional(row, "resets_at", timestamp),
    nextAttemptAt: optional(row, "next_attempt_at", timestamp),
    endReason: optional(row, "end_reason", oneOf(WAIT_END_REASONS)),
    startedAt: timestamp(row, "started_at"),
    endedAt: optional(row, "ended_at", timestamp),
  };
}

function toAttemptRow(row: StoreRow): AttemptRow {
  return {
    id: integer(row, "id"),
    kind: oneOf(ATTEMPT_KINDS)(row, "kind"),
    result: oneOf(ATTEMPT_RESULTS)(row, "result"),
    reason: optional(row, "reason", text),
    attemptedAt: timestamp(row, "attempted_at"),
  };
}
