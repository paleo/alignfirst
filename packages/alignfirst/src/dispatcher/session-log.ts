import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AlignfirstHome } from "../alignfirst-home.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { findLastSession, readSession, type SessionRow } from "./dispatcher-store.js";
import { requireDispatcher } from "./start-place.js";

/** The lines that `dispatcher logs` shows by default. */
export const DEFAULT_LOG_LINES = 50;
// The first lines of the messages may be private.
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;

export interface LogRequest {
  /** The row of a dispatcher session; the last one by default. */
  session: number | undefined;
  lines: number;
}

/** What locates the log of a dispatcher session. */
export type LoggedSession = Pick<SessionRow, "id" | "dispatcherId">;

export async function showLog(ctx: CommandContext, { session, lines }: LogRequest): Promise<void> {
  const { id, path } = await withStoreDatabase(ctx.alignfirstHome, (database) => {
    const found = requireLoggedSession(ctx, database, session);
    return { id: found.id, path: findSessionLog(ctx.alignfirstHome, found) };
  });
  if (path === undefined) throw new CliError(`Error: the dispatcher session ${id} has no log.`);
  const all = readFileSync(path, "utf8").trimEnd().split("\n");
  const shown = all.slice(-lines);
  const extent = shown.length < all.length ? `, the last ${shown.length} lines` : "";
  ctx.stdout.write(`Session ${id}, ${path}${extent}:\n\n${shown.join("\n")}\n`);
}

function requireLoggedSession(
  ctx: CommandContext,
  database: SqliteDatabase,
  id: number | undefined,
): SessionRow {
  const dispatcher = requireDispatcher(ctx, database);
  const session =
    id === undefined ? findLastSession(database, dispatcher.id) : readSession(database, id);
  if (session !== undefined && session.dispatcherId === dispatcher.id) return session;
  throw new CliError(
    `Error: the dispatcher ${dispatcher.id} has no session${id === undefined ? "" : ` ${id}`}. ` +
      `\`${ctx.form} dispatcher stats\` lists its sessions.`,
  );
}

/** The log of a session. Undefined without a file, as for a session of an earlier release. */
export function findSessionLog(
  alignfirstHome: AlignfirstHome,
  session: LoggedSession,
): string | undefined {
  const path = sessionLogPath(alignfirstHome, session);
  return existsSync(path) ? path : undefined;
}

export function sessionLogPath(
  alignfirstHome: AlignfirstHome,
  { id, dispatcherId }: LoggedSession,
): string {
  return join(alignfirstHome.path, "dispatcher-logs", dispatcherId, `${id}.log`);
}

export function appendToLog(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: DIRECTORY_MODE });
  appendFileSync(path, text, { mode: FILE_MODE });
}

/** Best-effort: a log that stays must not stop a dispatcher. */
export function removeSessionLogs(alignfirstHome: AlignfirstHome, sessions: LoggedSession[]): void {
  for (const session of sessions) {
    try {
      rmSync(sessionLogPath(alignfirstHome, session), { force: true });
    } catch {
      // Such as a directory that is no longer writable.
    }
  }
}
