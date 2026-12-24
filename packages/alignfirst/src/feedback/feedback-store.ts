import { inTransaction, parseStoreTimestamp } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";

/** Who can act on an entry. */
export const FEEDBACK_ABOUTS = ["alignfirst", "project", "machine", "other"] as const;
const FEEDBACK_STATES = ["pending", "escalated", "dismissed"] as const;
const RETENTION = "-90 days";

const ENTRY_COLUMNS =
  "id, about, title, body, state, resolution, created_at, " +
  "(SELECT COUNT(*) FROM feedback_report WHERE feedback_id = feedback.id) AS reports";

export type FeedbackAbout = (typeof FEEDBACK_ABOUTS)[number];
export type FeedbackState = (typeof FEEDBACK_STATES)[number];

export interface FeedbackEntry {
  id: number;
  about: FeedbackAbout;
  title: string;
  state: FeedbackState;
  // The issue of an escalated entry, or the reason of a dismissed one.
  resolution?: string;
  reports: number;
  createdAt: Date;
}

export interface FeedbackDetail extends FeedbackEntry {
  body: string;
  origins: FeedbackOrigin[];
}

// Where a report comes from.
export interface FeedbackOrigin {
  project?: string;
  ticket?: string;
  createdAt?: Date;
}

export interface NewFeedback {
  about: FeedbackAbout;
  title: string;
  body: string;
}

export function isFeedbackAbout(value: unknown): value is FeedbackAbout {
  return FEEDBACK_ABOUTS.some((about) => about === value);
}

/** Creates an entry with its first report; returns its ID. */
export function addFeedback(
  database: SqliteDatabase,
  { about, title, body }: NewFeedback,
  origin: FeedbackOrigin,
): number {
  return inTransaction(database, () => {
    const { lastInsertRowid: id } = database.run(
      "INSERT INTO feedback (about, title, body) VALUES (?, ?, ?)",
      about,
      title,
      body,
    );
    insertReport(database, id, origin);
    pruneFeedback(database);
    return id;
  });
}

/** Adds a report to an entry in any state. */
export function addFeedbackReport(
  database: SqliteDatabase,
  id: number,
  origin: FeedbackOrigin,
): void {
  inTransaction(database, () => {
    assertEntriesExist(database, [id]);
    insertReport(database, id, origin);
    pruneFeedback(database);
  });
}

function insertReport(database: SqliteDatabase, id: number, origin: FeedbackOrigin): void {
  database.run(
    "INSERT INTO feedback_report (feedback_id, project, ticket) VALUES (?, ?, ?)",
    id,
    origin.project ?? null,
    origin.ticket ?? null,
  );
}

// Deletes the resolved entries without a recent report; the cascade removes their reports.
function pruneFeedback(database: SqliteDatabase): void {
  database.run(
    "DELETE FROM feedback WHERE state <> 'pending' AND NOT EXISTS (" +
      "SELECT 1 FROM feedback_report WHERE feedback_id = feedback.id " +
      "AND feedback_report.created_at >= datetime('now', ?))",
    RETENTION,
  );
}

function assertEntriesExist(database: SqliteDatabase, ids: readonly number[]): void {
  const unknown = ids.filter(
    (id) => database.get("SELECT id FROM feedback WHERE id = ?", id) === undefined,
  );
  if (unknown.length === 0) return;
  throw new Error(`Error: no feedback entry ${unknown.join(", ")}. Nothing was changed.`);
}

export function listFeedback(database: SqliteDatabase, pendingOnly: boolean): FeedbackEntry[] {
  const filter = pendingOnly ? "WHERE state = 'pending' " : "";
  return database
    .all(`SELECT ${ENTRY_COLUMNS} FROM feedback ${filter}ORDER BY about, id`)
    .map(toFeedbackEntry);
}

function toFeedbackEntry(row: Record<string, unknown>): FeedbackEntry {
  const { id, about, title, state, resolution, reports } = row;
  const createdAt = parseStoreTimestamp(row.created_at);
  if (
    typeof id !== "number" ||
    !isFeedbackAbout(about) ||
    typeof title !== "string" ||
    !isFeedbackState(state) ||
    typeof reports !== "number" ||
    createdAt === undefined
  ) {
    throw new Error(`Error: the feedback entry ${id} is unreadable.`);
  }
  return { id, about, title, state, resolution: optionalText(resolution), reports, createdAt };
}

function isFeedbackState(value: unknown): value is FeedbackState {
  return FEEDBACK_STATES.some((state) => state === value);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function readFeedback(database: SqliteDatabase, id: number): FeedbackDetail | undefined {
  const row = database.get(`SELECT ${ENTRY_COLUMNS} FROM feedback WHERE id = ?`, id);
  if (row === undefined) return;
  const origins = database
    .all(
      "SELECT project, ticket, created_at FROM feedback_report WHERE feedback_id = ? ORDER BY id",
      id,
    )
    .map(
      (report): FeedbackOrigin => ({
        project: optionalText(report.project),
        ticket: optionalText(report.ticket),
        createdAt: parseStoreTimestamp(report.created_at),
      }),
    );
  return { ...toFeedbackEntry(row), body: String(row.body), origins };
}

/** Closes entries, whatever their current state; an unknown ID leaves all of them unchanged. */
export function resolveFeedback(
  database: SqliteDatabase,
  ids: readonly number[],
  state: Exclude<FeedbackState, "pending">,
  resolution: string | undefined,
): void {
  inTransaction(database, () => {
    assertEntriesExist(database, ids);
    for (const id of ids) {
      database.run(
        "UPDATE feedback SET state = ?, resolution = ? WHERE id = ?",
        state,
        resolution ?? null,
        id,
      );
    }
  });
}

export function countPendingFeedback(database: SqliteDatabase): number {
  return Number(
    database.get("SELECT COUNT(*) AS pending FROM feedback WHERE state = 'pending'")?.pending,
  );
}
