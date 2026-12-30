// The store of the AlignFirst home: one SQLite file for every `alignfirst` process that uses it.
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  accountAlignfirstHome,
  ALIGNFIRST_HOME_VARIABLE,
  type AlignfirstHome,
} from "../alignfirst-home.js";
import { errorMessage, isNodeError } from "../errors.js";
import { systemRealPath } from "../system-real-path.js";
import { isSqliteError, isSqliteWriteRefusal, openSqlite, type SqliteDatabase } from "./sqlite.js";

// Step `n` brings `user_version` from `n` to `n + 1`. No table or column name is a keyword of
// SQLite. `STRICT` would reject the type name `TIMESTAMP`.
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE store (
    realm      TEXT NOT NULL,
    entry      TEXT NOT NULL,
    payload    TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (realm, entry)
  )`,
  `CREATE TABLE dispatcher (
    id         TEXT PRIMARY KEY,
    start_path TEXT NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE dispatcher_session (
    id             INTEGER PRIMARY KEY,
    dispatcher_id  TEXT NOT NULL REFERENCES dispatcher (id),
    session_id     TEXT,
    profile        TEXT,
    turns          INTEGER NOT NULL DEFAULT 0,
    context_tokens INTEGER,
    end_reason     TEXT,
    started_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at       TIMESTAMP
  );

  CREATE TABLE dispatcher_run (
    id                    INTEGER PRIMARY KEY,
    dispatcher_session_id INTEGER NOT NULL REFERENCES dispatcher_session (id),
    ticket                TEXT NOT NULL,
    assistant_session_id  TEXT,
    resumed               INTEGER NOT NULL,
    prompt                TEXT NOT NULL,
    profile               TEXT,
    model                 TEXT,
    effort                TEXT,
    meta                  TEXT,
    phase                 TEXT NOT NULL,
    outcome               TEXT,
    session_file          TEXT,
    requested_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at            TIMESTAMP,
    ended_at              TIMESTAMP
  );

  CREATE TABLE dispatcher_event (
    id                    INTEGER PRIMARY KEY,
    dispatcher_id         TEXT NOT NULL REFERENCES dispatcher (id),
    kind                  TEXT NOT NULL,
    body                  TEXT NOT NULL,
    dispatcher_session_id INTEGER REFERENCES dispatcher_session (id),
    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE feedback (
    id         INTEGER PRIMARY KEY,
    about      TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    state      TEXT NOT NULL DEFAULT 'pending',
    resolution TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE feedback_report (
    id          INTEGER PRIMARY KEY,
    feedback_id INTEGER NOT NULL REFERENCES feedback (id) ON DELETE CASCADE,
    project     TEXT,
    ticket      TEXT,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`,
  `CREATE TABLE dispatcher_wait (
    id              INTEGER PRIMARY KEY,
    dispatcher_id   TEXT NOT NULL REFERENCES dispatcher (id),
    cause           TEXT NOT NULL,
    reason          TEXT NOT NULL,
    profile         TEXT,
    model           TEXT,
    resets_at       TIMESTAMP,
    next_attempt_at TIMESTAMP,
    end_reason      TEXT,
    started_at      TIMESTAMP NOT NULL,
    ended_at        TIMESTAMP
  );

  CREATE TABLE dispatcher_attempt (
    id           INTEGER PRIMARY KEY,
    wait_id      INTEGER NOT NULL REFERENCES dispatcher_wait (id),
    kind         TEXT NOT NULL,
    result       TEXT NOT NULL,
    reason       TEXT,
    attempted_at TIMESTAMP NOT NULL
  );

  ALTER TABLE dispatcher_run ADD COLUMN resolved_profile TEXT;
  ALTER TABLE dispatcher_run ADD COLUMN resolved_model TEXT;`,
  // `AUTOINCREMENT`: sessions, watches and events hold these IDs after the rows are pruned.
  `CREATE TABLE discussion (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    opener          TEXT NOT NULL,
    peer            TEXT NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_message_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    closed_at       TIMESTAMP,
    closed_by       TEXT
  );

  CREATE TABLE message (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    target         TEXT NOT NULL,
    source         TEXT,
    source_kind    TEXT NOT NULL,
    source_project TEXT,
    source_ticket  TEXT,
    body           TEXT NOT NULL,
    reply_to       INTEGER REFERENCES message (id) ON DELETE SET NULL,
    discussion_id  INTEGER REFERENCES discussion (id),
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at     TIMESTAMP,
    taken_at       TIMESTAMP,
    read_at        TIMESTAMP,
    cancelled_at   TIMESTAMP,
    receipt_id     INTEGER
  );

  CREATE INDEX message_target ON message (target, read_at);
  CREATE INDEX message_reply_to ON message (reply_to);
  CREATE INDEX message_discussion ON message (discussion_id);

  ALTER TABLE dispatcher_event ADD COLUMN message_id INTEGER;
  ALTER TABLE dispatcher_event ADD COLUMN discussion_id INTEGER;`,
  "ALTER TABLE dispatcher_run ADD COLUMN assistant_id TEXT;",
];
const STORE_FILE = "assistant.store.sqlite";
const PACKAGE_ROOT = new URL("../..", import.meta.url);
const BUSY_TIMEOUT_MS = 5000;
// The store holds prompts and messages: only its owner reads it.
const FILE_MODE = 0o600;
// The UTC text of SQLite's `CURRENT_TIMESTAMP`.
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// What the file system answers to a process that may not write a path.
const WRITE_REFUSAL_CODES = ["EROFS", "EACCES", "EPERM"];

// Rejects with the file and the reason when the store cannot be used.
export async function openStoreDatabase(alignfirstHome: AlignfirstHome): Promise<SqliteDatabase> {
  const path = storePath(alignfirstHome);
  try {
    if (!existsSync(path)) assertMayUpgrade(path);
    mkdirSync(dirname(path), { recursive: true });
    return prepareDatabase(await openSqlite(path), path);
  } catch (error) {
    throw unusableStore(path, error);
  }
}

/**
 * A build that runs from its source checkout never creates or upgrades the store of the account
 * home: the installed release would refuse the new schema. `found` is absent for a missing file.
 */
function assertMayUpgrade(path: string, found?: number): void {
  if (!isSourceBuild() || !isAccountStore(path)) return;
  const state =
    found === undefined
      ? "no store yet"
      : `schema version ${found}; this build needs ${MIGRATIONS.length}`;
  throw new Error(
    "a build that runs from its source checkout never creates or upgrades the store of the " +
      `account's AlignFirst home (${state}). Set ${ALIGNFIRST_HOME_VARIABLE} to another directory.`,
  );
}

/** The published package holds no `src/`. */
function isSourceBuild(): boolean {
  return ["src/cli.ts", "dist/cli.js"].every((path) => existsSync(new URL(path, PACKAGE_ROOT)));
}

/** Whether a link, or a `HOME` that leads there, makes `path` the store of the account home. */
function isAccountStore(path: string): boolean {
  const accountHome = accountAlignfirstHome();
  return (
    accountHome !== undefined && systemRealPath(path) === systemRealPath(storeFileIn(accountHome))
  );
}

function unusableStore(path: string, error: unknown): Error {
  return new Error(`The assistant store ${path} cannot be used: ${errorMessage(error)}`, {
    cause: error,
  });
}

/**
 * Whether a failure of the store means that the process may not write it, as in a sandbox. Such a
 * failure lasts, unlike a lock.
 */
export function isStoreWriteRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  if (isSqliteWriteRefusal(cause)) return true;
  return isNodeError(cause) && WRITE_REFUSAL_CODES.some((code) => code === cause.code);
}

/** Runs `action` on the store, then closes it. A failure of SQLite names the file. */
export async function withStoreDatabase<T>(
  alignfirstHome: AlignfirstHome,
  action: (database: SqliteDatabase) => T | Promise<T>,
): Promise<T> {
  const database = await openStoreDatabase(alignfirstHome);
  try {
    return await action(database);
  } catch (error) {
    throw isSqliteError(error) ? unusableStore(storePath(alignfirstHome), error) : error;
  } finally {
    database.close();
  }
}

export function storePath(alignfirstHome: AlignfirstHome): string {
  return storeFileIn(alignfirstHome.path);
}

function storeFileIn(directory: string): string {
  return join(directory, STORE_FILE);
}

// Closes the connection when it cannot be prepared.
function prepareDatabase(database: SqliteDatabase, path: string): SqliteDatabase {
  try {
    database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // Off by default under Bun, and without effect inside a transaction.
    database.exec("PRAGMA foreign_keys = ON");
    migrate(database, path);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

// Each step reads the version again in its transaction, so two instances cannot apply it twice.
function migrate(database: SqliteDatabase, path: string): void {
  for (;;) {
    const version = readVersion(database);
    if (version > MIGRATIONS.length) {
      throw new Error(
        `the file has schema version ${version}; this alignfirst knows up to ${MIGRATIONS.length}`,
      );
    }
    if (version === MIGRATIONS.length) return;
    assertMayUpgrade(path, version);
    chmodSync(path, FILE_MODE);
    inTransaction(database, () => {
      if (readVersion(database) !== version) return;
      database.exec(MIGRATIONS[version]);
      database.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

function readVersion(database: SqliteDatabase): number {
  const version = database.get("PRAGMA user_version")?.user_version;
  if (typeof version !== "number") throw new Error("the file has no readable schema version");
  return version;
}

/** The result of a transaction body. A promise is refused: it would settle after the commit. */
export type Settled<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * Runs `body` under the write lock. It does not nest. `body` holds SQLite statements and pure
 * computation: it reaches no file, no process, no network and no other lock, and it is synchronous.
 */
export function inTransaction<T>(database: SqliteDatabase, body: () => Settled<T>): T {
  return transact(database, "BEGIN IMMEDIATE", body);
}

/** Runs the reads of `body` on one state of the store, without the write lock. It does not nest. */
export function inSnapshot<T>(database: SqliteDatabase, body: () => Settled<T>): T {
  return transact(database, "BEGIN", body);
}

function transact<T>(database: SqliteDatabase, begin: string, body: () => T): T {
  database.exec(begin);
  try {
    const result = body();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // SQLite may have rolled back already.
    }
    throw error;
  }
}

// The UTC text of SQLite for a date, to the second.
export function formatStoreTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

// The date of SQLite's UTC text; undefined for any other value.
export function parseStoreTimestamp(value: unknown): Date | undefined {
  if (typeof value !== "string" || !TIMESTAMP_PATTERN.test(value)) return;
  const time = new Date(`${value.replace(" ", "T")}Z`);
  return Number.isNaN(time.getTime()) ? undefined : time;
}
