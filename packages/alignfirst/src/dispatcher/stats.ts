import type { CommandContext } from "../context.js";
import { withStoreDatabase } from "../store/database.js";
import {
  type EndReason,
  listRuns,
  listSessions,
  type RunRow,
  type SessionRow,
} from "./dispatcher-store.js";
import { findSessionLog } from "./session-log.js";
import { requireDispatcher } from "./start-place.js";

export interface SessionStats {
  id: number;
  sessionId: string | null;
  startedAt: Date;
  /** Null for an open session, as `endReason`. */
  endedAt: Date | null;
  endReason: EndReason | null;
  turns: number;
  /** The first run and the latest `done` run of each ticket belong to the session. */
  entireTickets: string[];
  partialTickets: string[];
  /** The assistant sessions that the session started. */
  startedAssistants: string[];
  /** The assistant sessions that it only resumed. */
  resumedAssistants: string[];
  /** The resumes per assistant session; null without an assistant session. */
  averageResumes: number | null;
}

/** One dispatcher session in `dispatcher stats --json`. Each date is an ISO text there. */
interface LoggedSessionStats extends SessionStats {
  /** The path of its log; null without one. */
  log: string | null;
}

export async function showStats(ctx: CommandContext, json: boolean): Promise<void> {
  const stats = await withStoreDatabase(ctx.alignfirstHome, (database) => {
    const { id } = requireDispatcher(ctx, database);
    return computeStats(listSessions(database, id), listRuns(database, id)).map((session) => ({
      ...session,
      log: findSessionLog(ctx.alignfirstHome, { id: session.id, dispatcherId: id }) ?? null,
    }));
  });
  ctx.stdout.write(json ? `${JSON.stringify(stats, undefined, 2)}\n` : renderStats(stats));
}

/** `runs` holds every run of the dispatcher, in the order of the requests. */
export function computeStats(sessions: SessionRow[], runs: RunRow[]): SessionStats[] {
  return sessions.map((session) => {
    const own = runs.filter((run) => run.dispatcherSessionId === session.id);
    const tickets = distinct(own.map(({ ticket }) => ticket));
    const entireTickets = tickets.filter((ticket) => isEntire(ticket, session.id, runs));
    const assistants = distinct(own.flatMap((run) => run.assistantSessionId ?? []));
    const startedAssistants = assistants.filter((id) =>
      own.some((run) => run.assistantSessionId === id && !run.resumed),
    );
    const resumes = own.filter(({ resumed }) => resumed).length;
    return {
      id: session.id,
      sessionId: session.sessionId ?? null,
      startedAt: session.startedAt,
      endedAt: session.endedAt ?? null,
      endReason: session.endReason ?? null,
      turns: session.turns,
      entireTickets,
      partialTickets: tickets.filter((ticket) => !entireTickets.includes(ticket)),
      startedAssistants,
      resumedAssistants: assistants.filter((id) => !startedAssistants.includes(id)),
      averageResumes: assistants.length === 0 ? null : resumes / assistants.length,
    };
  });
}

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function isEntire(ticket: string, sessionId: number, runs: RunRow[]): boolean {
  const ofTicket = runs.filter((run) => run.ticket === ticket);
  const lastDone = ofTicket.findLast(({ outcome }) => outcome === "done");
  return (
    ofTicket[0].dispatcherSessionId === sessionId && lastDone?.dispatcherSessionId === sessionId
  );
}

function renderStats(stats: LoggedSessionStats[]): string {
  if (stats.length === 0) return "No dispatcher session.\n";
  return stats.map(renderSession).join("\n");
}

function renderSession(stats: LoggedSessionStats): string {
  const { startedAt, endedAt, averageResumes } = stats;
  return [
    `Session ${stats.id} (${stats.sessionId ?? "no session ID"})`,
    `  Started: ${startedAt.toISOString()}`,
    `  Ended: ${endedAt === null ? "open" : `${endedAt.toISOString()}, ${stats.endReason}`}`,
    `  Log: ${stats.log ?? "none"}`,
    `  Turns: ${stats.turns}`,
    `  Tickets handled entirely: ${renderList(stats.entireTickets)}`,
    `  Tickets handled partially: ${renderList(stats.partialTickets)}`,
    `  Assistant sessions started: ${renderList(stats.startedAssistants)}`,
    `  Assistant sessions started earlier and resumed: ${renderList(stats.resumedAssistants)}`,
    `  Average resumes per assistant session: ${averageResumes === null ? "none" : averageResumes.toFixed(1)}`,
    "",
  ].join("\n");
}

function renderList(values: string[]): string {
  return values.length === 0 ? "none" : `${values.length} (${values.join(", ")})`;
}
