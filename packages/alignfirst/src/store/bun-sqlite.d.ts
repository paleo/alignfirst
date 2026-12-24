// The part of Bun's built-in SQLite module that the adapter uses. Bun provides the module at
// runtime; no package declares it.
declare module "bun:sqlite" {
  export class Database {
    constructor(filename: string);
    exec(sql: string): void;
    prepare(sql: string): Statement;
    close(): void;
  }

  export interface Statement {
    // null when no row matches.
    get(...params: SqlValue[]): Record<string, unknown> | null;
    all(...params: SqlValue[]): Record<string, unknown>[];
    run(...params: SqlValue[]): RunResult;
  }

  type SqlValue = string | number | null;

  interface RunResult {
    changes: number;
    lastInsertRowid: number | bigint;
  }
}
