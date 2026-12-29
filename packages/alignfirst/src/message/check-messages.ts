import { dispatcherSessionId } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { writeOrFail } from "../output.js";
import { isStoreWriteRefusal, withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { requireAddress } from "./address.js";
import { markUnread, receiveMessages } from "./message-store.js";
import { renderMessage } from "./render-message.js";

/**
 * Marks the unread messages of the caller as read, then prints them. The mark comes first: from
 * there on, nobody cancels them and no other check prints them. Every failure is a `CliError`. A
 * failed output takes the mark back, unless the store refuses that write too.
 */
export async function checkMessages(ctx: CommandContext): Promise<void> {
  if (dispatcherSessionId(ctx.env) !== undefined) {
    throw new CliError(
      "Error: this session is a dispatcher: its supervisor delivers its messages in its turns.",
    );
  }
  const address = requireAddress(ctx);
  try {
    await withStoreDatabase(ctx.alignfirstHome, (database) => deliver(ctx, database, address));
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(`${describeFailure(error)}\nReason: ${errorMessage(error)}`);
  }
}

async function deliver(
  ctx: CommandContext,
  database: SqliteDatabase,
  address: string,
): Promise<void> {
  const now = new Date(Date.now());
  const received = receiveMessages(database, address, now);
  if (received.length === 0) return;
  const text = received
    .map((message) => `${renderMessage(message, { form: ctx.form, now, watchCommands: true })}\n`)
    .join("\n");
  try {
    await writeOrFail(ctx.stdout, text, "the messages stay unread");
  } catch (error) {
    markUnread(database, received);
    throw error;
  }
}

// A refused write lasts as long as the session stays in its sandbox. Any other failure may pass,
// so it carries no order: the next check tries again. It cannot tell the state of the messages.
function describeFailure(error: unknown): string {
  if (!isStoreWriteRefusal(error)) return "Error: this session could not read its messages.";
  return (
    "Error: this session cannot read its messages: it may not write the assistant store, " +
    "probably because it runs in a sandbox. Run this command outside the sandbox when your " +
    "harness allows it. Otherwise, stop checking the messages in this session."
  );
}
