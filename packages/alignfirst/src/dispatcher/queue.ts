import { dispatcherSessionId } from "../caller-identity.js";
import { CliError, toCliError } from "../cli-error.js";
import { checkQueuedRun, type QueuedRunRequest } from "../code/code-cli.js";
import type { CommandContext } from "../context.js";
import { findMainWorktree } from "../git.js";
import { openStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { findOpenSession, queueRun, readDispatcher, type SessionRow } from "./dispatcher-store.js";

/**
 * `assistant new` and `assistant resume` inside a dispatcher session: the supervisor starts the run
 * later. `tokens` starts with the command.
 */
export async function queueAssistantRun(ctx: CommandContext, tokens: string[]): Promise<number> {
  try {
    const request = checkQueuedRun(ctx, tokens);
    const id = await insertRun(ctx, request);
    ctx.stdout.write(
      `Run ${id} queued on ticket ${request.ticket}. The event of its end opens a later turn.\n`,
    );
    return 0;
  } catch (error) {
    throw toCliError(error);
  }
}

async function insertRun(
  ctx: CommandContext,
  { ticket, resume, message, profile }: QueuedRunRequest,
): Promise<number> {
  const database = await openStoreDatabase(ctx.home);
  try {
    const session = requireOpenSession(ctx, database);
    return queueRun(database, {
      dispatcherSessionId: session.id,
      ticket,
      prompt: message,
      profile,
      resume,
    });
  } finally {
    database.close();
  }
}

function requireOpenSession(ctx: CommandContext, database: SqliteDatabase): SessionRow {
  const dispatcherId = dispatcherSessionId(ctx.env);
  const dispatcher =
    dispatcherId === undefined ? undefined : readDispatcher(database, dispatcherId);
  if (dispatcher === undefined) {
    throw new CliError(`Error: the store holds no dispatcher ${dispatcherId}.`);
  }
  const { id, startPath } = dispatcher;
  if (findMainWorktree(ctx.cwd) !== startPath) {
    throw new CliError(
      `Error: a dispatcher starts every assistant from its start place. Run the command from ${startPath}.`,
    );
  }
  const session = findOpenSession(database, id);
  if (session !== undefined) return session;
  throw new CliError(
    `Error: the dispatcher ${id} has no open session: \`${ctx.form} dispatcher run\` opens one.`,
  );
}
