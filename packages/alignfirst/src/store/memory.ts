import type { AlignfirstHome } from "../alignfirst-home.js";
import { errorMessage } from "../errors.js";
import { inTransaction, openStoreDatabase, parseStoreTimestamp } from "./database.js";
import type { SqliteDatabase } from "./sqlite.js";

// The realm of a row that belongs to no project.
export const GLOBAL_REALM = "global";

// The lenient access to the table `store`, for the model lists and the quota readings. When the
// store cannot be used, the memory stays unavailable for the invocation: reads find nothing, writes
// do nothing, and the file stays untouched.
export interface Memory {
  // Why the memory is unavailable for this invocation, when it is.
  unavailability(): Promise<string | undefined>;
  read(realm: string, entry: string): Promise<MemoryRow | undefined>;
  // The row as written; undefined when the memory is unavailable.
  write(realm: string, entry: string, payload: unknown): Promise<MemoryRow | undefined>;
  close(): void;
}

export interface MemoryRow {
  payload: unknown;
  // The last write, parsed from the UTC text of SQLite.
  updatedAt: Date;
}

// The connection opens at the first call.
export function createMemory(alignfirstHome: AlignfirstHome): Memory {
  let opening: Promise<void> | undefined;
  let database: SqliteDatabase | undefined;
  let reason: string | undefined;

  async function connect(): Promise<SqliteDatabase | undefined> {
    opening ??= openStoreDatabase(alignfirstHome).then(
      (opened) => {
        database = opened;
      },
      (error: unknown) => {
        reason = errorMessage(error);
      },
    );
    await opening;
    return database;
  }

  async function use<T>(action: (opened: SqliteDatabase) => T): Promise<T | undefined> {
    const opened = await connect();
    if (opened === undefined) return;
    try {
      return action(opened);
    } catch (error) {
      reason = errorMessage(error);
      close();
      return;
    }
  }

  function close(): void {
    const opened = database;
    database = undefined;
    try {
      opened?.close();
    } catch {
      // The connection is gone either way.
    }
  }

  return {
    async unavailability() {
      await connect();
      return reason;
    },
    async read(realm, entry) {
      return use((opened) => readRow(opened, realm, entry));
    },
    async write(realm, entry, payload) {
      return use((opened) => writeRow(opened, realm, entry, JSON.stringify(payload)));
    },
    close,
  };
}

// Parts joined with `:`, the object first as `type:id` pairs, the attribute last. In an id, `%` is
// written `%25` and `:` is written `%3A`.
export function entryName(
  object: readonly (readonly [type: string, id: string])[],
  attribute: string,
): string {
  const pairs = object.map(([type, id]) => `${type}:${escapeId(id)}`);
  return [...pairs, attribute].join(":");
}

function escapeId(id: string): string {
  return id.replaceAll("%", "%25").replaceAll(":", "%3A");
}

function readRow(database: SqliteDatabase, realm: string, entry: string): MemoryRow | undefined {
  return toMemoryRow(
    database.get(
      "SELECT payload, updated_at FROM store WHERE realm = ? AND entry = ?",
      realm,
      entry,
    ),
  );
}

// The row comes back from the upsert, so a concurrent writer cannot replace it before it is read.
function writeRow(
  database: SqliteDatabase,
  realm: string,
  entry: string,
  payload: string,
): MemoryRow | undefined {
  return inTransaction(database, () =>
    toMemoryRow(
      database.get(
        "INSERT INTO store (realm, entry, payload) VALUES (?, ?, ?) " +
          "ON CONFLICT (realm, entry) DO UPDATE SET " +
          "payload = excluded.payload, updated_at = CURRENT_TIMESTAMP " +
          "RETURNING payload, updated_at",
        realm,
        entry,
        payload,
      ),
    ),
  );
}

// A row whose payload or time cannot be read is absent.
function toMemoryRow(row: Record<string, unknown> | undefined): MemoryRow | undefined {
  if (row === undefined) return;
  const { payload } = row;
  const updatedAt = parseStoreTimestamp(row.updated_at);
  if (typeof payload !== "string" || updatedAt === undefined) return;
  try {
    return { payload: JSON.parse(payload), updatedAt };
  } catch {
    return;
  }
}
