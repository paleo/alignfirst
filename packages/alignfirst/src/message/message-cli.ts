import { parseArgs } from "node:util";

import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { resolveCallerIdentity } from "../caller-identity.js";
import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { formatDuration, parseDuration } from "../duration.js";
import { readMessageInput } from "../message-input.js";
import { parseBareCommandArgs, parseCommandArgs } from "../parse-args.js";
import { escapeControlCharacters } from "../project/format.js";
import { withStoreDatabase } from "../store/database.js";
import { listWatches, removeWatch } from "../watch/watch-store.js";
import { notASide, requireAddress, requireDiscussion, type TargetOption } from "./address.js";
import { checkMessages } from "./check-messages.js";
import {
  cancelMessage,
  closeDiscussion,
  DISCUSSION_IDLE_MS,
  discussionClosure,
  type DiscussionRow,
  listMessages,
  listMessagesOf,
  type MessageRow,
  messageState,
  otherSide,
  readMessage,
} from "./message-store.js";
import { describeSource } from "./render-message.js";
import { DEFAULT_EXPIRY_MS, sendMessage } from "./send-message.js";

const ID_PATTERN = /^[1-9]\d*$/;
// The store holds dates of four-digit years.
const MAX_EXPIRY_MS = 365 * 24 * 3_600_000;
const TARGET_OPTIONS = ["dispatcher", "ticket", "agent", "to", "reply-to", "discussion"] as const;
const SESSION_OPTIONS: readonly TargetOption["kind"][] = ["dispatcher", "ticket", "agent", "to"];

export async function runMessage(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const usage = messageUsage(ctx);
  try {
    switch (command) {
      case "send":
        return await sendCommand(ctx, rest, usage);
      case "check":
        return await checkCommand(ctx, rest, usage);
      case "list":
        return await listCommand(ctx, rest, usage);
      case "cancel":
        return await cancelCommand(ctx, rest, usage);
      case "close":
        return await closeCommand(ctx, rest, usage);
      case "--help":
      case "-h":
        parseBareCommandArgs(ctx, args, usage);
        return 0;
      default:
        throw new CliError(`Unknown or missing message command.\n\n${usage}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function messageUsage({ form, alignfirstHome }: CommandContext): string {
  const idle = DISCUSSION_IDLE_MS / 60_000;
  return `Usage:
  ${form} message send (--dispatcher <path> | --ticket <id> | --agent <session-file>
      | --to <address> | --reply-to <id> | --discussion <id>)
      [--discuss] [--expires <duration>] (--message "..." | --message-file <path|->)
  ${form} message check
  ${form} message list [--all] [--json]
  ${form} message cancel <id>
  ${form} message close <discussion-id>

Messages between the dispatchers, the assistants and the coding agents of one AlignFirst home. A
message waits in the inbox of its target, which reads it at its next check. It interrupts nothing.

A session has one address:
  - assistant:<id> for a dispatcher or a non-interactive assistant;
  - agent:<id> for a coding agent launched by \`${form} code\`;
  - <harness>:<session id> for an interactive session.
A terminal, a cron and OpenClaw have none: they send messages, and receive no answer.

send stores a message for one target:
  --dispatcher <path>     the dispatcher whose start place is the main worktree of <path>;
  --ticket <id>           the non-interactive assistant that runs on this ticket, in any project.
                          A dispatcher reaches only an assistant that it started;
  --agent <session-file>  the coding agent of this session file, while its run lasts;
  --to <address>          this address, whether its session runs or not;
  --reply-to <id>         the sender of a message that you received;
  --discussion <id>       the other side of an open discussion.

An unread message expires after ${formatDuration(DEFAULT_EXPIRY_MS)}. --expires gives another delay, such as 30m or 48h, at most
${formatDuration(MAX_EXPIRY_MS)}. A message to a dispatcher does not expire. It starts at once the retry and the probes
that the waits of the dispatcher plan.

The sessions check their messages when \`awareness\` is true in ${alignfirstHomeLabel(alignfirstHome)}/settings.json. A
non-interactive assistant and the coding agents it launches check them whatever the setting.
While the setting is off, send accepts only them, a dispatcher, --reply-to and --discussion.

--discuss opens a discussion with its first message, and needs a sender with an address. Either side
then answers with --discussion. A --reply-to to a message of an open discussion joins it. The
discussion closes for both sides with close, or after ${idle} minutes without a message. A message of a
closed discussion is still answered with --reply-to.

check marks the messages that wait for the caller as read, and prints them, oldest first. It prints
nothing when there are none. A dispatcher session is refused check: its
supervisor delivers its messages.

list prints the caller's address, then the messages that the caller sent or received, without their
text. --all lists every message of the store. The states are:
  - unread: no check has printed it;
  - taken: a dispatcher turn that received it runs, or failed;
  - read, then answered. A --reply-to answers its message. In a discussion, a message also answers
    every message that its sender had received from the other side;
  - expired and cancelled.

cancel withdraws a message that is neither read nor taken. A session cancels only the messages it
sent. A caller without an address cancels any message.
close ends a discussion of the caller for both sides, and removes the caller's watch of it.

Every caller may run these commands, a coding agent included. The CLI records the sender, its project
and its ticket from the sender's environment: a clue to who speaks, never a proof.
`;
}

async function sendCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        dispatcher: { type: "string" },
        ticket: { type: "string" },
        agent: { type: "string" },
        to: { type: "string" },
        "reply-to": { type: "string" },
        discussion: { type: "string" },
        discuss: { type: "boolean", default: false },
        expires: { type: "string" },
        message: { type: "string", short: "m" },
        "message-file": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const target = parseTarget(values);
  if (values.discuss && !SESSION_OPTIONS.includes(target.kind)) {
    throw new CliError("Error: --discuss goes with --dispatcher, --ticket, --agent or --to.");
  }
  const expiresInMs = values.expires === undefined ? undefined : parseExpiry(values.expires);
  const body = readMessageInput(ctx.cwd, values.message, values["message-file"]);
  if (body === undefined) throw new CliError("Error: --message or --message-file is required.");
  if (body.trim() === "") throw new CliError("Error: the message is blank.");
  await sendMessage(ctx, { target, body, discuss: values.discuss, expiresInMs });
  return 0;
}

type TargetValues = Partial<Record<(typeof TARGET_OPTIONS)[number], string>>;

function parseTarget(values: TargetValues): TargetOption {
  const [given, ...others] = TARGET_OPTIONS.flatMap((option) => {
    const value = values[option];
    return value === undefined ? [] : [{ option, value }];
  });
  if (given === undefined || others.length > 0) {
    const names = TARGET_OPTIONS.map((option) => `--${option}`).join(", ");
    throw new CliError(`Error: send takes exactly one target among ${names}.`);
  }
  const { option, value } = given;
  if (value.trim() === "") throw new CliError(`Error: --${option} is blank.`);
  switch (option) {
    case "dispatcher":
      return { kind: "dispatcher", path: value };
    case "ticket":
      return { kind: "ticket", ticket: value };
    case "agent":
      return { kind: "agent", sessionFile: value };
    case "to":
      return { kind: "to", address: value };
    case "reply-to":
      return { kind: "reply", id: parseId(value, "a message") };
    case "discussion":
      return { kind: "discussion", id: parseId(value, "a discussion") };
  }
}

function parseId(value: string, owner: string): number {
  const id = Number(value);
  if (ID_PATTERN.test(value) && Number.isSafeInteger(id)) return id;
  throw new CliError(`Error: "${value}" is not the ID of ${owner}: a positive integer.`);
}

function parseExpiry(value: string): number {
  const expiresInMs = parseDuration(value, "--expires");
  if (expiresInMs <= MAX_EXPIRY_MS) return expiresInMs;
  throw new CliError(`Error: --expires is at most ${formatDuration(MAX_EXPIRY_MS)}.`);
}

async function checkCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  await checkMessages(ctx);
  return 0;
}

async function listCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        all: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const address = resolveCallerIdentity(ctx.env)?.key;
  const rows = await withStoreDatabase(ctx.alignfirstHome, (database) => {
    if (values.all) return listMessages(database);
    return address === undefined ? [] : listMessagesOf(database, address);
  });
  const now = new Date(Date.now());
  if (values.json) {
    ctx.stdout.write(renderJson(address, rows, now));
    return 0;
  }
  const own = address === undefined ? "You have no address." : `Your address: ${address}`;
  const hint = ` \`${ctx.form} message list --all\` lists every message.`;
  ctx.stdout.write(`${own}${address === undefined && !values.all ? hint : ""}\n`);
  for (const row of rows) ctx.stdout.write(`${describeMessage(row, now)}\n`);
  return 0;
}

// Neither form of the list gives the text of a message: `message check` alone does.
function renderJson(address: string | undefined, rows: MessageRow[], now: Date): string {
  const messages = rows.map((row) => {
    const { body: _body, answered: _answered, ...fields } = row;
    return { ...fields, state: messageState(row, now) };
  });
  // A field without a value is null.
  const text = JSON.stringify({ address, messages }, (_key, value) => value ?? null, 2);
  return `${text}\n`;
}

function describeMessage(message: MessageRow, now: Date): string {
  const { id, source, target, replyTo, discussionId } = message;
  const dates = {
    sent: message.createdAt,
    expires: message.expiresAt,
    taken: message.takenAt,
    read: message.readAt,
    cancelled: message.cancelledAt,
  };
  return [
    String(id),
    messageState(message, now),
    `from ${describeSource(source)}`,
    `to ${escapeControlCharacters(target)}`,
    ...Object.entries(dates).flatMap(([label, date]) =>
      date === undefined ? [] : [`${label} ${date.toISOString()}`],
    ),
    ...(replyTo === undefined ? [] : [`answers ${replyTo}`]),
    ...(discussionId === undefined ? [] : [`discussion ${discussionId}`]),
  ].join("  ");
}

async function cancelCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const id = parseIdArgument(ctx, args, usage, "a message");
  if (id === undefined) return 0;
  const sender = resolveCallerIdentity(ctx.env)?.key;
  await withStoreDatabase(ctx.alignfirstHome, (database) => {
    const now = new Date(Date.now());
    if (!cancelMessage(database, id, sender, now)) {
      throw uncancelled(readMessage(database, id), id, sender, now);
    }
  });
  ctx.stdout.write(`Message ${id} cancelled.\n`);
  return 0;
}

/** The ID that the command takes; undefined when it printed the usage instead. */
function parseIdArgument(
  ctx: CommandContext,
  args: string[],
  usage: string,
  owner: string,
): number | undefined {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: { help: { type: "boolean", short: "h", default: false } },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return;
  }
  if (positionals.length !== 1) throw new CliError(`Error: give exactly one ID, of ${owner}.`);
  return parseId(positionals[0], owner);
}

function uncancelled(
  message: MessageRow | undefined,
  id: number,
  sender: string | undefined,
  now: Date,
): CliError {
  if (message === undefined) return new CliError(`Error: no message ${id}.`);
  const state = messageState(message, now);
  if (sender !== undefined && message.source.address !== sender) {
    return new CliError(
      `Error: this session did not send the message ${id}, so it cannot cancel it. Its state: ${state}.`,
    );
  }
  return new CliError(`Error: the message ${id} cannot be cancelled. Its state: ${state}.`);
}

async function closeCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const id = parseIdArgument(ctx, args, usage, "a discussion");
  if (id === undefined) return 0;
  const side = requireAddress(ctx);
  await withStoreDatabase(ctx.alignfirstHome, (database) => {
    const discussion = requireDiscussion(database, id);
    if (otherSide(discussion, side) === undefined) throw notASide(id);
    const now = new Date(Date.now());
    if (!closeDiscussion(database, id, side, now)) {
      throw alreadyClosed(requireDiscussion(database, id), now);
    }
  });
  removeDiscussionWatches(ctx, side, id);
  ctx.stdout.write(`Discussion ${id} closed.\n`);
  return 0;
}

// `watch add --name` gives any name.
function removeDiscussionWatches(ctx: CommandContext, owner: string, discussionId: number): void {
  for (const { name, source } of listWatches(ctx.alignfirstHome, owner)) {
    if (source.kind === "discussion" && source.id === discussionId) {
      removeWatch(ctx.alignfirstHome, owner, name);
    }
  }
}

function alreadyClosed(discussion: DiscussionRow, now: Date): CliError {
  const closure = discussionClosure(discussion, now);
  const cause =
    closure?.by === undefined
      ? `by itself, after ${formatDuration(DISCUSSION_IDLE_MS)} without a message`
      : `by ${closure.by}`;
  return new CliError(`Error: the discussion ${discussion.id} is already closed, ${cause}.`);
}
