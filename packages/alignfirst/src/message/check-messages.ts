import { dispatcherSessionId } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { withStoreDatabase } from "../store/database.js";
import { requireAddress } from "./address.js";
import { type InboxMessage, receiveMessages } from "./message-store.js";
import { renderMessage } from "./render-message.js";

/**
 * Marks the unread messages of the caller as read, and returns the text to print: empty without a
 * message. Every failure is a `CliError`, and leaves the messages unread.
 */
export async function checkMessages(ctx: CommandContext): Promise<string> {
  if (dispatcherSessionId(ctx.env) !== undefined) {
    throw new CliError(
      "Error: this session is a dispatcher: its supervisor delivers its messages in its turns.",
    );
  }
  const address = requireAddress(ctx);
  const now = new Date(Date.now());
  const received = await receive(ctx, address, now);
  return received
    .map((message) => `${renderMessage(message, { form: ctx.form, now, watchCommands: true })}\n`)
    .join("\n");
}

async function receive(ctx: CommandContext, address: string, now: Date): Promise<InboxMessage[]> {
  try {
    return await withStoreDatabase(ctx.home, (database) => receiveMessages(database, address, now));
  } catch (error) {
    throw new CliError(
      "Error: this session cannot read its messages, probably because it runs in a sandbox that " +
        "keeps it from writing the assistant store. Stop checking the messages in this session.\n" +
        `Reason: ${errorMessage(error)}`,
    );
  }
}
