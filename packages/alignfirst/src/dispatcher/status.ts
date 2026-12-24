import { listActivity } from "../activity.js";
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
  type EndReason,
  type EventKind,
  type EventRow,
  findLastSession,
  listDeliveredMessages,
  listLatestLoopRuns,
  listPendingEvents,
  listRunsInPhase,
  type RunOutcome,
  type RunPhase,
  type RunRow,
  type SessionRow,
} from "./dispatcher-store.js";
import { dispatcherLockPath, requireDispatcher } from "./start-place.js";
import { describeFailure } from "./turn-message.js";
import { describeRetry, retryAfter, toTurnFailure, type TurnRetry } from "./turn-retry.js";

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
  /** The retry that the supervisor awaits. */
  retry: TurnRetry | null;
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
  ctx.stdout.write(json ? `${JSON.stringify(status, undefined, 2)}\n` : renderStatus(status));
}

function readStatus(ctx: CommandContext, database: SqliteDatabase): DispatcherStatus {
  const { id, startPath } = requireDispatcher(ctx, database);
  const session = findLastSession(database, id);
  const pid = supervisorPid(ctx, id) ?? null;
  const turns = listTurns(ctx, id, startPath);
  // The end of the supervisor closes the session.
  const running = pid !== null && session !== undefined && session.endReason === undefined;
  return {
    id,
    startPath,
    supervisorPid: pid,
    session: session === undefined ? null : toSessionStatus(session),
    lastTurn: turns.length === 0 ? null : toTurnStatus(turns[0]),
    retry: (running ? awaitedRetry(turns, supervisorStart(ctx, id, pid)) : undefined) ?? null,
    tickets: listLatestLoopRuns(database, id).map(toRunStatus),
    queuedRuns: listRunsInPhase(database, id, "queued").map(toRunStatus),
    runningRuns: listRunsInPhase(database, id, "running").map(toRunStatus),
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

// The supervisor counts the failed turns from its start. Without its activity record, which is
// best-effort, the turns of an earlier run count too.
function supervisorStart(ctx: CommandContext, id: string, pid: number | null): string | undefined {
  return listActivity(ctx.home).find(
    (activity) => activity.pid === pid && activity.assistantId === id,
  )?.startedAt;
}

/** The retry that the failed turns since the last success give. `turns` is newest first. */
function awaitedRetry(turns: SessionRecord[], since: string | undefined): TurnRetry | undefined {
  const own = turns
    .map(({ frontmatter }) => frontmatter)
    .filter(({ startedAt }) => since === undefined || startedAt >= since);
  const firstOther = own.findIndex(({ status }) => status !== "failed");
  const failures = (firstOther === -1 ? own : own.slice(0, firstOther)).reverse();
  return retryAfter(
    failures.map((turn) => toTurnFailure(turn, Date.parse(turn.endedAt ?? turn.startedAt))),
    own.some(({ status }) => status === "succeeded"),
  );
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

function toSessionStatus(session: SessionRow): SessionStatus {
  return {
    id: session.id,
    sessionId: session.sessionId ?? null,
    profile: session.profile ?? null,
    turns: session.turns,
    contextTokens: session.contextTokens ?? null,
    endReason: session.endReason ?? null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? null,
  };
}

function toRunStatus(run: RunRow): RunStatus {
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
    outcome: run.outcome ?? null,
    sessionFile: run.sessionFile === undefined ? null : currentSessionPath(run.sessionFile),
  };
}

function toEventStatus({ id, kind, body, createdAt }: EventRow): EventStatus {
  return { id, kind, body, createdAt };
}

function renderStatus(status: DispatcherStatus): string {
  const { id, startPath, supervisorPid: pid, session, lastTurn, retry, messages } = status;
  const lines = [
    `Dispatcher ${id} of ${startPath}`,
    pid === null ? "Supervisor: not running" : `Supervisor: running, pid ${pid}`,
    `Session: ${session === null ? "none" : describeSession(session)}`,
    `Last turn: ${lastTurn === null ? "no record" : describeTurn(lastTurn)}`,
    ...(retry === null ? [] : [`Retry: ${describeRetry(retry)}`]),
    ...section("Tickets", status.tickets.map(describeTicket)),
    ...section("Queued runs", status.queuedRuns.map(describeRun)),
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

function describeTicket(run: RunStatus): string {
  return `${run.ticket}: ${run.outcome ?? run.phase}, ${describeSessionOf(run)}`;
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
    }
  });
}
