// The messages and the discussions of the assistant store. An address is a caller identity key.
// Every date comes from the caller, so the present is `Date.now()` alone.
import { formatStoreTimestamp, inTransaction } from "../store/database.js";
import { columnReaders, mapRow, optional, type StoreRow } from "../store/rows.js";
import type { SqliteDatabase } from "../store/sqlite.js";

/** A discussion closes by itself after this time without a message. */
export const DISCUSSION_IDLE_MS = 30 * 60_000;
const RETENTION_MS = 90 * 24 * 3_600_000;
const SOURCE_KINDS = ["dispatcher", "assistant", "agent", "session", "none"] as const;
// Holds when the row `answer` answers the row `message`: it names it, or it is a later message of the
// other side of the discussion, sent once that side had received `message`. `receipt_id` is the last
// message of the store at that moment: two dates of the same second would not tell which came first.
const IS_ANSWER =
  "answer.cancelled_at IS NULL AND (answer.reply_to = message.id OR (" +
  "answer.discussion_id = message.discussion_id AND answer.source = message.target " +
  "AND answer.id > message.receipt_id))";
const MESSAGE_COLUMNS = `message.*, EXISTS (SELECT 1 FROM message AS answer WHERE ${IS_ANSWER}) AS answered`;
// The parameter is the address. A dispatcher reads its messages in two steps, taken then read.
const WAITING = "target = ? AND read_at IS NULL AND taken_at IS NULL AND cancelled_at IS NULL";
// The parameters are the address and the present.
const RECEIVABLE = `${WAITING} AND (expires_at IS NULL OR expires_at > ?)`;
const messageColumn = columnReaders("message");
const discussionColumn = columnReaders("discussion");

export type SourceKind = (typeof SOURCE_KINDS)[number];

/** `taken`: a dispatcher turn that received the message runs, or failed. */
export type MessageState = "cancelled" | "answered" | "read" | "expired" | "taken" | "unread";

export interface MessageRow {
  id: number;
  target: string;
  source: MessageSource;
  body: string;
  replyTo: number | undefined;
  discussionId: number | undefined;
  createdAt: Date;
  /** Undefined for a message that does not expire. */
  expiresAt: Date | undefined;
  takenAt: Date | undefined;
  readAt: Date | undefined;
  cancelledAt: Date | undefined;
  /** Another message answers this one: a reply, or a later message of the discussion. */
  answered: boolean;
}

/** What the CLI recorded about the sender, from its environment. */
export interface MessageSource {
  kind: SourceKind;
  /** Undefined for a sender without an address. */
  address: string | undefined;
  /** The main worktree of the sender's working directory. */
  project: string | undefined;
  ticket: string | undefined;
}

export interface DiscussionRow {
  id: number;
  opener: string;
  peer: string;
  createdAt: Date;
  lastMessageAt: Date;
  closedAt: Date | undefined;
  /** Undefined for a discussion that closed by itself. */
  closedBy: string | undefined;
}

export interface DiscussionClosure {
  at: Date;
  /** The side that closed the discussion; undefined when it closed by itself. */
  by: string | undefined;
}

export function messageState(message: MessageRow, now: Date): MessageState {
  if (message.cancelledAt !== undefined) return "cancelled";
  if (message.answered) return "answered";
  if (message.readAt !== undefined) return "read";
  if (message.takenAt !== undefined) return "taken";
  if (message.expiresAt !== undefined && message.expiresAt <= now) return "expired";
  return "unread";
}

/** How the discussion closed; undefined while it is open. Nothing writes the closure by itself. */
export function discussionClosure(
  { closedAt, closedBy, lastMessageAt }: DiscussionRow,
  now: Date,
): DiscussionClosure | undefined {
  if (closedAt !== undefined) return { at: closedAt, by: closedBy };
  const idleAt = new Date(lastMessageAt.getTime() + DISCUSSION_IDLE_MS);
  return idleAt < now ? { at: idleAt, by: undefined } : undefined;
}

/** The side of the discussion that faces `address`; undefined when `address` is no side of it. */
export function otherSide({ opener, peer }: DiscussionRow, address: string): string | undefined {
  if (address === opener) return peer;
  return address === peer ? opener : undefined;
}

export interface NewMessage {
  target: string;
  source: MessageSource;
  body: string;
  expiresAt: Date | undefined;
  link: MessageLink | undefined;
}

export type MessageLink =
  /** The message opens a discussion between `opener` and its target. */
  | { kind: "opening"; opener: string }
  | { kind: "discussion"; id: number }
  /** The message also joins the discussion of the one it answers, while that discussion is open. */
  | { kind: "reply"; to: MessageRow };

export interface StoredMessage {
  id: number;
  discussionId: number | undefined;
}

/** Stores a message, then prunes. Undefined when the discussion of its link is closed. */
export function insertMessage(
  database: SqliteDatabase,
  { target, source, body, expiresAt, link }: NewMessage,
  now: Date,
): StoredMessage | undefined {
  return inTransaction(database, () => {
    const discussionId = joinDiscussion(database, target, link, now);
    if (discussionId === undefined && link?.kind === "discussion") return;
    const { lastInsertRowid: id } = database.run(
      "INSERT INTO message (target, source, source_kind, source_project, source_ticket, body, " +
        "reply_to, discussion_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      target,
      source.address ?? null,
      source.kind,
      source.project ?? null,
      source.ticket ?? null,
      body,
      link?.kind === "reply" ? link.to.id : null,
      discussionId ?? null,
      formatStoreTimestamp(now),
      expiresAt === undefined ? null : formatStoreTimestamp(expiresAt),
    );
    pruneMessages(database, now);
    return { id, discussionId };
  });
}

/** The discussion that the message belongs to, opened or kept open by it. */
function joinDiscussion(
  database: SqliteDatabase,
  target: string,
  link: MessageLink | undefined,
  now: Date,
): number | undefined {
  if (link === undefined) return;
  if (link.kind === "opening") {
    return database.run(
      "INSERT INTO discussion (opener, peer, created_at, last_message_at) VALUES (?, ?, ?, ?)",
      link.opener,
      target,
      formatStoreTimestamp(now),
      formatStoreTimestamp(now),
    ).lastInsertRowid;
  }
  const id = link.kind === "reply" ? link.to.discussionId : link.id;
  const discussion = id === undefined ? undefined : readDiscussion(database, id);
  if (discussion === undefined || discussionClosure(discussion, now) !== undefined) return;
  database.run(
    "UPDATE discussion SET last_message_at = ? WHERE id = ?",
    formatStoreTimestamp(now),
    discussion.id,
  );
  return discussion.id;
}

/**
 * Deletes the messages read, cancelled or expired for more than 90 days, then the discussions
 * closed for as long that hold no message. A message to a dispatcher has no expiry, so it stays
 * until it is read or cancelled.
 */
function pruneMessages(database: SqliteDatabase, now: Date): void {
  const limit = new Date(now.getTime() - RETENTION_MS);
  const messageLimit = formatStoreTimestamp(limit);
  database.run(
    "DELETE FROM message WHERE read_at < ? OR cancelled_at < ? OR expires_at < ?",
    messageLimit,
    messageLimit,
    messageLimit,
  );
  database.run(
    "DELETE FROM discussion WHERE (closed_at < ? OR last_message_at < ?) " +
      "AND NOT EXISTS (SELECT 1 FROM message WHERE discussion_id = discussion.id)",
    messageLimit,
    formatStoreTimestamp(new Date(limit.getTime() - DISCUSSION_IDLE_MS)),
  );
}

export interface InboxMessage {
  message: MessageRow;
  /** The discussion that the message belongs to. */
  discussion: DiscussionRow | undefined;
}

/** Marks the messages that wait for `address` as read, and returns them, oldest first. */
export function receiveMessages(
  database: SqliteDatabase,
  address: string,
  now: Date,
): InboxMessage[] {
  return inTransaction(database, () => markReceived(database, address, "read_at", now));
}

// Fails on a read-only store even when no message waits.
function markReceived(
  database: SqliteDatabase,
  address: string,
  mark: "read_at" | "taken_at",
  now: Date,
): InboxMessage[] {
  const at = formatStoreTimestamp(now);
  const received = database
    .all(`SELECT ${MESSAGE_COLUMNS} FROM message WHERE ${RECEIVABLE} ORDER BY id`, address, at)
    .map((row) => withDiscussion(database, toMessageRow(row)));
  database.run(
    `UPDATE message SET ${mark} = ?, receipt_id = (SELECT MAX(id) FROM message) WHERE ${RECEIVABLE}`,
    at,
    address,
    at,
  );
  return received;
}

function withDiscussion(database: SqliteDatabase, message: MessageRow): InboxMessage {
  const { discussionId: id } = message;
  return { message, discussion: id === undefined ? undefined : readDiscussion(database, id) };
}

/** Takes back the read of messages that their target did not get. */
export function markUnread(database: SqliteDatabase, messages: InboxMessage[]): void {
  inTransaction(database, () => {
    for (const { message } of messages) {
      database.run("UPDATE message SET read_at = NULL, receipt_id = NULL WHERE id = ?", message.id);
    }
  });
}

/** The number of messages that wait for the dispatcher of `address`: no turn has taken them. */
export function countWaitingMessages(database: SqliteDatabase, address: string): number {
  const row = database.get(`SELECT COUNT(*) AS waiting FROM message WHERE ${WAITING}`, address);
  return row === undefined ? 0 : messageColumn.integer(row, "waiting");
}

export interface ReceivableCount {
  receivable: number;
  /** Those of `receivable` created before the bound. None without a bound. */
  earlier: number;
}

/**
 * The number of messages that a check of `address` would print now, and those of them created
 * before `bound`. One query counts both, on one state of the store.
 */
export function countReceivableMessages(
  database: SqliteDatabase,
  address: string,
  now: Date,
  bound: Date | undefined,
): ReceivableCount {
  const row = database.get(
    "SELECT COUNT(*) AS receivable, COUNT(CASE WHEN created_at < ? THEN 1 END) AS earlier " +
      `FROM message WHERE ${RECEIVABLE}`,
    bound === undefined ? null : formatStoreTimestamp(bound),
    address,
    formatStoreTimestamp(now),
  );
  if (row === undefined) return { receivable: 0, earlier: 0 };
  return {
    receivable: messageColumn.integer(row, "receivable"),
    earlier: messageColumn.integer(row, "earlier"),
  };
}

/** The messages that wait for the dispatcher of `address`, oldest first. */
export function listWaitingMessages(database: SqliteDatabase, address: string): MessageRow[] {
  return database
    .all(`SELECT ${MESSAGE_COLUMNS} FROM message WHERE ${WAITING} ORDER BY id`, address)
    .map(toMessageRow);
}

/**
 * Marks the messages that wait for the dispatcher of `address` as taken by a turn, and returns
 * them, oldest first. Runs in the transaction of the caller.
 */
export function takeMessages(database: SqliteDatabase, address: string, now: Date): InboxMessage[] {
  return markReceived(database, address, "taken_at", now);
}

export function readMessage(database: SqliteDatabase, id: number): MessageRow | undefined {
  return mapRow(
    database.get(`SELECT ${MESSAGE_COLUMNS} FROM message WHERE id = ?`, id),
    toMessageRow,
  );
}

/** The first message that answers the message `id`. */
export function readAnswer(database: SqliteDatabase, id: number): MessageRow | undefined {
  return mapRow(
    database.get(
      `SELECT ${MESSAGE_COLUMNS} FROM message WHERE message.id = (` +
        "SELECT answer.id FROM message AS answer JOIN message ON message.id = ? " +
        `WHERE ${IS_ANSWER} ORDER BY answer.id LIMIT 1)`,
      id,
    ),
    toMessageRow,
  );
}

export function readDiscussion(database: SqliteDatabase, id: number): DiscussionRow | undefined {
  return mapRow(database.get("SELECT * FROM discussion WHERE id = ?", id), toDiscussionRow);
}

/** The discussions that `address` is a side of, oldest first. */
export function listDiscussionsOf(database: SqliteDatabase, address: string): DiscussionRow[] {
  return database
    .all("SELECT * FROM discussion WHERE opener = ? OR peer = ? ORDER BY id", address, address)
    .map(toDiscussionRow);
}

/** The messages of a discussion, oldest first. */
export function listDiscussionMessages(database: SqliteDatabase, id: number): MessageRow[] {
  return database
    .all(`SELECT ${MESSAGE_COLUMNS} FROM message WHERE discussion_id = ? ORDER BY id`, id)
    .map(toMessageRow);
}

/** Every message, oldest first. */
export function listMessages(database: SqliteDatabase): MessageRow[] {
  return database.all(`SELECT ${MESSAGE_COLUMNS} FROM message ORDER BY id`).map(toMessageRow);
}

/** The messages that `address` sent or received, oldest first. */
export function listMessagesOf(database: SqliteDatabase, address: string): MessageRow[] {
  return database
    .all(
      `SELECT ${MESSAGE_COLUMNS} FROM message WHERE source = ? OR target = ? ORDER BY id`,
      address,
      address,
    )
    .map(toMessageRow);
}

/**
 * Cancels a message that is neither read, taken nor cancelled. With a `sender`, only a message that
 * it sent. Returns false when nothing was cancelled.
 */
export function cancelMessage(
  database: SqliteDatabase,
  id: number,
  sender: string | undefined,
  now: Date,
): boolean {
  const { changes } = database.run(
    "UPDATE message SET cancelled_at = ? WHERE id = ? AND (? IS NULL OR source = ?) " +
      "AND read_at IS NULL AND taken_at IS NULL AND cancelled_at IS NULL",
    formatStoreTimestamp(now),
    id,
    sender ?? null,
    sender ?? null,
  );
  return changes > 0;
}

/** Closes an open discussion for both sides. Returns false when it is closed already. */
export function closeDiscussion(
  database: SqliteDatabase,
  id: number,
  side: string,
  now: Date,
): boolean {
  return inTransaction(database, () => {
    const discussion = readDiscussion(database, id);
    if (discussion === undefined || discussionClosure(discussion, now) !== undefined) return false;
    database.run(
      "UPDATE discussion SET closed_at = ?, closed_by = ? WHERE id = ?",
      formatStoreTimestamp(now),
      side,
      id,
    );
    return true;
  });
}

function toMessageRow(row: StoreRow): MessageRow {
  const { text, integer, timestamp, oneOf } = messageColumn;
  return {
    id: integer(row, "id"),
    target: text(row, "target"),
    source: {
      kind: oneOf(SOURCE_KINDS)(row, "source_kind"),
      address: optional(row, "source", text),
      project: optional(row, "source_project", text),
      ticket: optional(row, "source_ticket", text),
    },
    body: text(row, "body"),
    replyTo: optional(row, "reply_to", integer),
    discussionId: optional(row, "discussion_id", integer),
    createdAt: timestamp(row, "created_at"),
    expiresAt: optional(row, "expires_at", timestamp),
    takenAt: optional(row, "taken_at", timestamp),
    readAt: optional(row, "read_at", timestamp),
    cancelledAt: optional(row, "cancelled_at", timestamp),
    answered: integer(row, "answered") === 1,
  };
}

function toDiscussionRow(row: StoreRow): DiscussionRow {
  const { text, integer, timestamp } = discussionColumn;
  return {
    id: integer(row, "id"),
    opener: text(row, "opener"),
    peer: text(row, "peer"),
    createdAt: timestamp(row, "created_at"),
    lastMessageAt: timestamp(row, "last_message_at"),
    closedAt: optional(row, "closed_at", timestamp),
    closedBy: optional(row, "closed_by", text),
  };
}
