import { CliError, toCliError } from "../cli-error.js";
import { checkQueuedRun } from "../code/supervised-launch.js";
import type { CommandContext } from "../context.js";
import { findMainWorktree } from "../git.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { findOpenSession, queueRun, type SessionRow } from "./dispatcher-store.js";
import { requireDispatcher } from "./start-place.js";

/**
 * `assistant new` and `assistant resume` inside a dispatcher session: the supervisor starts the run
 * later. `tokens` starts with the command.
 */
export async function queueAssistantRun(ctx: CommandContext, tokens: string[]): Promise<number> {
  try {
    await withStoreDatabase(ctx.alignfirstHome, (database) =>
      queueCheckedRun(ctx, database, tokens),
    );
    return 0;
  } catch (error) {
    throw toCliError(error);
  }
}

function queueCheckedRun(ctx: CommandContext, database: SqliteDatabase, tokens: string[]): void {
  const { startPath, session } = requireOpenSession(ctx, database);
  if (findMainWorktree(ctx.cwd) !== startPath) {
    throw new CliError(
      `Error: a dispatcher starts every assistant from its start place. Run the command from ${startPath}.`,
    );
  }
  const { message, ...request } = checkQueuedRun(ctx, tokens, {
    startPath,
    profile: session.profile,
  });
  const id = queueRun(database, {
    ...request,
    dispatcherSessionId: session.id,
    prompt: message,
  });
  ctx.stdout.write(
    `Run ${id} queued on ticket ${request.ticket}. The event of its end opens a later turn.\n`,
  );
}

interface QueueingSession {
  startPath: string;
  session: SessionRow;
}

function requireOpenSession(ctx: CommandContext, database: SqliteDatabase): QueueingSession {
  const { id, startPath } = requireDispatcher(ctx, database);
  const session = findOpenSession(database, id);
  if (session !== undefined) return { startPath, session };
  throw new CliError(
    `Error: the dispatcher ${id} has no open session: \`${ctx.form} dispatcher run\` opens one.`,
  );
}
