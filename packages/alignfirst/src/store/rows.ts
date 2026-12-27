// The readers of a row of the store. A value of another type than its column fails the command.
import { parseStoreTimestamp } from "./database.js";

export type StoreRow = Record<string, unknown>;

export type ColumnReader<T> = (row: StoreRow, column: string) => T;

export interface ColumnReaders {
  text: ColumnReader<string>;
  integer: ColumnReader<number>;
  timestamp: ColumnReader<Date>;
  oneOf<T extends string>(values: readonly T[]): ColumnReader<T>;
}

/** The column readers of a table, whose name goes to their errors. */
export function columnReaders(table: string): ColumnReaders {
  return {
    text(row, column) {
      const value = row[column];
      return typeof value === "string" ? value : unreadable(table, row, column);
    },
    integer(row, column) {
      const value = row[column];
      return typeof value === "number" ? value : unreadable(table, row, column);
    },
    timestamp: (row, column) => parseStoreTimestamp(row[column]) ?? unreadable(table, row, column),
    oneOf: (values) => (row, column) =>
      values.find((value) => value === row[column]) ?? unreadable(table, row, column),
  };
}

function unreadable(table: string, row: StoreRow, column: string): never {
  throw new Error(
    `Error: the assistant store holds an unreadable ${column} in the ${table} row ${row.id}.`,
  );
}

export function mapRow<T>(row: StoreRow | undefined, convert: (row: StoreRow) => T): T | undefined {
  return row === undefined ? undefined : convert(row);
}

export function optional<T>(row: StoreRow, column: string, read: ColumnReader<T>): T | undefined {
  return row[column] === null ? undefined : read(row, column);
}
