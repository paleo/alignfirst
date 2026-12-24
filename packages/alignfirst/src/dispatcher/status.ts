import { currentSessionPath } from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import { lockHolderPid } from "../pid-lock.js";
import { escapeControlCharacters } from "../project/format.js";
import { openStoreDatabase } from "../store/database.js";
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

/** The document of `dispatcher status --json`. Each date is an ISO text there. */
export interface DispatcherStatus {
  id: string;
  startPath: string;
  /** Null when no supervisor runs. */
  supervisorPid: number | null;
  /** The open session, else the last one; null before the first turn. */
  session: SessionStatus | null;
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
  const database = await openStoreDatabase(ctx.home);
  try {
    const status = readStatus(ctx, database);
    ctx.stdout.write(json ? `${JSON.stringify(status, undefined, 2)}\n` : renderStatus(status));
  } finally {
    database.close();
  }
}

function readStatus(ctx: CommandContext, database: SqliteDatabase): DispatcherStatus {
  const { id, startPath } = requireDispatcher(ctx, database);
  const session = findLastSession(database, id);
  return {
    id,
    startPath,
    supervisorPid: supervisorPid(ctx, id) ?? null,
    session: session === undefined ? null : toSessionStatus(session),
    tickets: listLatestLoopRuns(database, id).map(toRunStatus),
    queuedRuns: listRunsInPhase(database, id, "queued").map(toRunStatus),
    runningRuns: listRunsInPhase(database, id, "running").map(toRunStatus),
    pendingEvents: listPendingEvents(database, id).map(toEventStatus),
    messages: listDeliveredMessages(database, id).map(toEventStatus),
  };
}

function supervisorPid(ctx: CommandContext, dispatcherId: string): number | undefined {
  return lockHolderPid(dispatcherLockPath(ctx.home, dispatcherId));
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
  const { id, startPath, supervisorPid: pid, session, messages } = status;
  const lines = [
    `Dispatcher ${id} of ${startPath}`,
    pid === null ? "Supervisor: not running" : `Supervisor: running, pid ${pid}`,
    `Session: ${session === null ? "none" : describeSession(session)}`,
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
  const database = await openStoreDatabase(ctx.home);
  try {
    const { id } = requireDispatcher(ctx, database);
    const event = addEvent(database, id, "message", message);
    ctx.stdout.write(`Message ${event} queued for the next turn.\n`);
    if (supervisorPid(ctx, id) === undefined) {
      ctx.stdout.write(
        `No supervisor runs: the message waits for the next \`${ctx.form} dispatcher run\`.\n`,
      );
    }
  } finally {
    database.close();
  }
}
