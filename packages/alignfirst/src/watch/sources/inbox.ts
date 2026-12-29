// The sources that read the assistant store: a message, a discussion.
import type { AlignfirstHome } from "../../alignfirst-home.js";
import { supervisorPid } from "../../dispatcher/start-place.js";
import { findDispatcherOf } from "../../message/address.js";
import {
  discussionClosure,
  listDiscussionMessages,
  type MessageRow,
  messageState,
  otherSide,
  readAnswer,
  readDiscussion,
  readMessage,
} from "../../message/message-store.js";
import { describeClosure } from "../../message/render-message.js";
import { inSnapshot, withStoreDatabase } from "../../store/database.js";
import type { SqliteDatabase } from "../../store/sqlite.js";
import type { DiscussionReading, EventDraft, MessageReading } from "../events.js";
import type { DiscussionSource, MessageSource } from "../watch-store.js";
import type { PollContext } from "./run-cli.js";

// `--answer` waits this long after the read.
const ANSWER_DELAY_MS = 30 * 60_000;
// A message that does not expire is reported unread after this time.
const UNREAD_DELAY_MS = 24 * 3_600_000;

export function readMessageSource(
  { id, answer }: MessageSource,
  context: PollContext,
): Promise<MessageReading> {
  return withStoreDatabase(context.alignfirstHome, (database) => {
    const message = readMessage(database, id);
    if (message === undefined) throw new Error(`the store holds no message ${id}.`);
    return { kind: "message", end: findEnd(database, message, answer, context) };
  });
}

/** The event that ends the watch; undefined while the message has more to wait for. */
function findEnd(
  database: SqliteDatabase,
  message: MessageRow,
  answer: boolean,
  context: PollContext,
): EventDraft | undefined {
  const now = new Date(Date.now());
  const state = messageState(message, now);
  const label = `message ${message.id}`;
  switch (state) {
    case "answered":
      return { type: state, summary: describeAnswer(database, message, context, now) };
    case "cancelled":
      return { type: state, summary: `${label} was cancelled` };
    case "expired":
      return { type: state, summary: `${label} expired without being read` };
    case "read":
      if (!answer) return { type: state, summary: `${label} was read` };
      if (!hasPassed(message.readAt, ANSWER_DELAY_MS, now)) return;
      return {
        type: "unanswered",
        summary: `${label} was read ${ANSWER_DELAY_MS / 60_000} minutes ago or more, and has no answer`,
      };
    case "taken":
    case "unread": {
      const cause = findUnreadCause(database, message, context.alignfirstHome, now);
      if (cause === undefined) return;
      return { type: "unread", summary: `${label} stays in the inbox of its dispatcher: ${cause}` };
    }
  }
}

function describeAnswer(
  database: SqliteDatabase,
  { id }: MessageRow,
  { owner, form }: PollContext,
  now: Date,
): string {
  const answer = readAnswer(database, id);
  if (answer === undefined) return `message ${id} has an answer`;
  const summary = `message ${answer.id} answers message ${id}`;
  // The command prints the unread messages of its caller, and is refused to a dispatcher.
  const printable =
    messageState(answer, now) === "unread" &&
    answer.target === owner &&
    findDispatcherOf(database, owner) === undefined;
  return printable ? `${summary}: \`${form} message check\` prints it` : summary;
}

function hasPassed(since: Date | undefined, delayMs: number, now: Date): boolean {
  return since !== undefined && now.getTime() - since.getTime() >= delayMs;
}

/** Why a message to a dispatcher is reported unread. A message that expires is never reported so. */
function findUnreadCause(
  database: SqliteDatabase,
  { target, createdAt, expiresAt }: MessageRow,
  alignfirstHome: AlignfirstHome,
  now: Date,
): string | undefined {
  if (expiresAt !== undefined) return;
  const dispatcher = findDispatcherOf(database, target);
  if (dispatcher === undefined || supervisorPid(alignfirstHome, dispatcher.id) === undefined) {
    return "no supervisor of this dispatcher runs";
  }
  if (!hasPassed(createdAt, UNREAD_DELAY_MS, now)) return;
  return `it was sent ${UNREAD_DELAY_MS / 3_600_000} hours ago or more`;
}

export function readDiscussionSource(
  { id, reads }: DiscussionSource,
  { alignfirstHome, owner, form }: PollContext,
): Promise<DiscussionReading> {
  return withStoreDatabase(alignfirstHome, (database) => {
    const now = new Date(Date.now());
    // A message sent between two separate reads would come with the closure that it prevents.
    const { discussion, messages } = inSnapshot(database, () => ({
      discussion: readDiscussion(database, id),
      messages: listDiscussionMessages(database, id),
    }));
    if (discussion === undefined) throw new Error(`the store holds no discussion ${id}.`);
    const other = otherSide(discussion, owner);
    if (other === undefined) throw new Error(`${owner} is no side of the discussion ${id}.`);
    const closure = discussionClosure(discussion, now);
    return {
      kind: "discussion",
      unread: messages
        .filter((message) => message.target === owner && messageState(message, now) === "unread")
        .map((message) => message.id),
      read: messages
        .filter((message) => reads && message.target === other && message.readAt !== undefined)
        .map((message) => message.id),
      checkCommand: `${form} message check`,
      closed: closure === undefined ? undefined : describeClosure(id, other, closure),
    };
  });
}
