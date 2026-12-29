// The only module that knows the two SQLite runtimes: `node:sqlite` under Node, `bun:sqlite` under
// Bun.
import type { DatabaseSync } from "node:sqlite";

import { errorMessage, isNodeError } from "../errors.js";

const SQLITE_RUNTIME_HINT = "The assistant store needs Node.js 22.13 or later, or Bun.";
// The primary result codes of a refused write. SQLite reports a file that it may not create as one
// that it cannot open.
const SQLITE_READONLY = 8;
const SQLITE_CANTOPEN = 14;

// One import per process, so that concurrent opens share one warning filter.
let nodeSqlite: Promise<typeof DatabaseSync> | undefined;

export interface SqliteDatabase {
  exec(sql: string): void;
  // undefined when no row matches.
  get(sql: string, ...params: SqlValue[]): Record<string, unknown> | undefined;
  all(sql: string, ...params: SqlValue[]): Record<string, unknown>[];
  run(sql: string, ...params: SqlValue[]): SqliteRunResult;
  close(): void;
}

export type SqlValue = string | number | null;

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}

interface NativeRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export function openSqlite(path: string): Promise<SqliteDatabase> {
  return process.versions.bun === undefined ? openNodeSqlite(path) : openBunSqlite(path);
}

async function openNodeSqlite(path: string): Promise<SqliteDatabase> {
  nodeSqlite ??= importNodeSqlite();
  const Database = await nodeSqlite;
  const database = new Database(path);
  return {
    exec: (sql) => database.exec(sql),
    get: (sql, ...params) => database.prepare(sql).get(...params),
    all: (sql, ...params) => database.prepare(sql).all(...params),
    run: (sql, ...params) => toRunResult(database.prepare(sql).run(...params)),
    close: () => database.close(),
  };
}

// Node 22 warns that SQLite is experimental when the module loads. Every other warning still
// prints.
async function importNodeSqlite(): Promise<typeof DatabaseSync> {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning: string | Error, ...rest: unknown[]): void => {
    if (isSqliteWarning(warning, rest[0])) return;
    Reflect.apply(emitWarning, process, [warning, ...rest]);
  };
  try {
    // A dynamic import: `node:sqlite` is absent under Bun, and its import emits the warning.
    return (await import("node:sqlite")).DatabaseSync;
  } catch (error) {
    throw explainMissingSqlite(error);
  } finally {
    process.emitWarning = emitWarning;
  }
}

// Node.js has `node:sqlite` without a flag from 22.13; the package supports 22.11.
function explainMissingSqlite(error: unknown): unknown {
  if (!isNodeError(error) || error.code !== "ERR_UNKNOWN_BUILTIN_MODULE") return error;
  return new Error(`${errorMessage(error)}\n${SQLITE_RUNTIME_HINT}`, { cause: error });
}

function isSqliteWarning(warning: string | Error, type: unknown): boolean {
  const message = typeof warning === "string" ? warning : warning.message;
  return type === "ExperimentalWarning" && message.startsWith("SQLite");
}

/** An error of either SQLite runtime. */
export function isSqliteError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "SQLiteError" || (isNodeError(error) && error.code === "ERR_SQLITE_ERROR");
}

/** Whether SQLite was refused the write of its file, or its creation. */
export function isSqliteWriteRefusal(error: unknown): boolean {
  if (!(error instanceof Error) || !isSqliteError(error)) return false;
  const code = primaryResultCode(error);
  return code === SQLITE_READONLY || code === SQLITE_CANTOPEN;
}

// Node gives the result code in `errcode`, Bun in `errno`. An extended code keeps the primary one
// in its low byte.
function primaryResultCode(error: Error): number | undefined {
  const code = "errcode" in error ? error.errcode : "errno" in error ? error.errno : undefined;
  return typeof code === "number" ? code & 0xff : undefined;
}

// Both runtimes type the figures as `number | bigint`.
function toRunResult(result: NativeRunResult): SqliteRunResult {
  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
}

async function openBunSqlite(path: string): Promise<SqliteDatabase> {
  // A dynamic import: `bun:sqlite` exists only under Bun.
  const { Database } = await import("bun:sqlite");
  const database = new Database(path);
  return {
    exec: (sql) => database.exec(sql),
    get: (sql, ...params) => database.prepare(sql).get(...params) ?? undefined,
    all: (sql, ...params) => database.prepare(sql).all(...params),
    run: (sql, ...params) => toRunResult(database.prepare(sql).run(...params)),
    close: () => database.close(),
  };
}
