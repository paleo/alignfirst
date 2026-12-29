import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { hastenWait } from "../dispatcher/dispatcher-store.js";
import { supervisorPid } from "../dispatcher/start-place.js";
import { awarenessOf } from "../settings.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  findRun,
  isRunAddress,
  type MessageTarget,
  readsWhateverSetting,
  resolveSource,
  resolveTarget,
  type TargetOption,
} from "./address.js";
import { insertMessage, type MessageLink } from "./message-store.js";
import { describeDiscussionWatch } from "./render-message.js";

/** The delay after which an unread message expires, unless its target is a dispatcher. */
export const DEFAULT_EXPIRY_MS = 24 * 3_600_000;

export interface SendRequest {
  target: TargetOption;
  body: string;
  /** Open a discussion with this message. */
  discuss?: boolean;
  expiresInMs?: number;
}

/** Stores a message and prints its ID, with what the sender needs to know of its delivery. */
export function sendMessage(ctx: CommandContext, request: SendRequest): Promise<void> {
  return withStoreDatabase(ctx.alignfirstHome, (database) => {
    const source = resolveSource(ctx);
    const target = resolveTarget(ctx, database, request.target);
    assertWillBeRead(ctx, database, request.target, target);
    const { address, dispatcher } = target;
    if (address === source.address) {
      throw new CliError("Error: this message would go to its own sender.");
    }
    const now = new Date(Date.now());
    const expiresAt = expiryOf(request, target, now);
    const link = linkOf(request, target, source.address);
    const stored = insertMessage(
      database,
      { target: address, source, body: request.body, expiresAt, link },
      now,
    );
    if (stored === undefined) {
      throw new CliError(
        "Error: this discussion is closed. Answer a message of it with " +
          `\`${ctx.form} message send --reply-to <id>\`.`,
      );
    }
    ctx.stdout.write(`Message ${stored.id} sent to ${address}.\n`);
    if (request.discuss === true && stored.discussionId !== undefined) {
      printOpening(ctx, stored.discussionId, source.kind === "dispatcher");
    }
    if (dispatcher !== undefined) reachDispatcher(ctx, database, dispatcher.id, now);
    else if (request.target.kind === "to" && expiresAt !== undefined) {
      printAbsence(ctx, address, expiresAt);
    }
  });
}

// Without the setting, only a session that reads whatever its value, or that takes part in the
// exchange, reads.
function assertWillBeRead(
  ctx: CommandContext,
  database: SqliteDatabase,
  option: TargetOption,
  { address }: MessageTarget,
): void {
  if (option.kind === "reply" || option.kind === "discussion") return;
  if (awarenessOf(ctx) || readsWhateverSetting(ctx.alignfirstHome, database, address)) return;
  throw new CliError(
    `Error: nobody would read this message: ${address} checks its messages only when ` +
      `\`awareness\` is true in ${alignfirstHomeLabel(ctx.alignfirstHome)}/settings.json.`,
  );
}

function expiryOf(
  { expiresInMs }: SendRequest,
  { dispatcher }: MessageTarget,
  now: Date,
): Date | undefined {
  if (dispatcher === undefined) return new Date(now.getTime() + (expiresInMs ?? DEFAULT_EXPIRY_MS));
  if (expiresInMs === undefined) return;
  throw new CliError("Error: a message to a dispatcher does not expire: it takes no --expires.");
}

function linkOf(
  { target: option, discuss }: SendRequest,
  { replyTo }: MessageTarget,
  sender: string | undefined,
): MessageLink | undefined {
  if (replyTo !== undefined) return { kind: "reply", to: replyTo };
  if (option.kind === "discussion") return { kind: "discussion", id: option.id };
  if (discuss !== true) return;
  if (sender !== undefined) return { kind: "opening", opener: sender };
  throw new CliError(
    "Error: --discuss needs a sender with an address, and this caller has none: no answer would reach it.",
  );
}

// The supervisor of a dispatcher opens a turn at each message: that session needs no watch.
function printOpening({ stdout, form }: CommandContext, id: number, isDispatcher: boolean): void {
  stdout.write(`Discussion ${id} opened.\n`);
  if (!isDispatcher) stdout.write(`${describeDiscussionWatch(form, id)}\n`);
}

function reachDispatcher(
  ctx: CommandContext,
  database: SqliteDatabase,
  dispatcherId: string,
  now: Date,
): void {
  // The message may tell that the cause of a wait is repaired.
  if (supervisorPid(ctx.alignfirstHome, dispatcherId) !== undefined)
    hastenWait(database, dispatcherId, now);
  else {
    ctx.stdout.write(
      `No supervisor runs: the message waits for the next \`${ctx.form} dispatcher run\`.\n`,
    );
  }
}

function printAbsence(ctx: CommandContext, address: string, expiresAt: Date): void {
  if (!isRunAddress(address) || findRun(ctx.alignfirstHome, address) !== undefined) return;
  ctx.stdout.write(
    `No session ${address} runs now: the message waits for its next run, and expires at ` +
      `${expiresAt.toISOString()}.\n`,
  );
}
