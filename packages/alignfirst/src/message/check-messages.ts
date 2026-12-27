import { dispatcherSessionId } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { writeOrFail } from "../output.js";
import { inTransaction, withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { requireAddress } from "./address.js";
import { assertWritable, listUnreadMessages, markRead } from "./message-store.js";
import { renderMessage } from "./render-message.js";

/**
 * Prints the unread messages of the caller, then marks them as read. A check that is cut short
 * leaves them unread, so a message is printed at least once. Every failure is a `CliError`.
 */
export async function checkMessages(ctx: CommandContext): Promise<void> {
  if (dispatcherSessionId(ctx.env) !== undefined) {
    throw new CliError(
      "Error: this session is a dispatcher: its supervisor delivers its messages in its turns.",
    );
  }
  const address = requireAddress(ctx);
  try {
    await withStoreDatabase(ctx.home, (database) => deliver(ctx, database, address));
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      "Error: this session cannot read its messages, probably because it runs in a sandbox that " +
        "keeps it from writing the assistant store. Stop checking the messages in this session.\n" +
        `Reason: ${errorMessage(error)}`,
    );
  }
}

async function deliver(
  ctx: CommandContext,
  database: SqliteDatabase,
  address: string,
): Promise<void> {
  const now = new Date(Date.now());
  assertWritable(database);
  const unread = listUnreadMessages(database, address, now);
  if (unread.length === 0) return;
  const text = unread
    .map((message) => `${renderMessage(message, { form: ctx.form, now, watchCommands: true })}\n`)
    .join("\n");
  await writeOrFail(ctx.stdout, text, "the messages stay unread");
  inTransaction(database, () => {
    for (const { message } of unread) markRead(database, message.id, now);
  });
}
