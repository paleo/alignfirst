import { chmodSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { inTransaction, openStoreDatabase, storePath } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { alignfirstHomeOf, makeTempDir } from "../helpers.js";

// The first schema, as the released versions wrote it.
const VERSION_1 = `
  CREATE TABLE store (
    realm      TEXT NOT NULL,
    entry      TEXT NOT NULL,
    payload    TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (realm, entry)
  );
  INSERT INTO store (realm, entry, payload) VALUES ('global', 'harness:codex:models', '{}');
  PRAGMA user_version = 1;
`;

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("openStoreDatabase", () => {
  it("adds the later tables to a file at version 1, keeps its rows and closes it to others", async () => {
    const home = makeTempDir("alignfirst-store-");
    homes.push(home);
    mkdirSync(dirname(storePath(alignfirstHomeOf(home))));
    const former = new DatabaseSync(storePath(alignfirstHomeOf(home)));
    former.exec(VERSION_1);
    former.close();
    chmodSync(storePath(alignfirstHomeOf(home)), 0o644);

    const database = await openStoreDatabase(alignfirstHomeOf(home));
    try {
      expect(database.all("SELECT entry FROM store")).toEqual([
        expect.objectContaining({ entry: "harness:codex:models" }),
      ]);
      expect(statSync(storePath(alignfirstHomeOf(home))).mode & 0o777).toBe(0o600);
      const tables = database
        .all("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .map(({ name }) => name);
      expect(tables).toEqual(
        expect.arrayContaining([
          "dispatcher",
          "dispatcher_session",
          "dispatcher_run",
          "dispatcher_event",
          "dispatcher_wait",
          "dispatcher_attempt",
          "feedback",
          "feedback_report",
          "message",
          "discussion",
        ]),
      );
    } finally {
      database.close();
    }
  });
});

// Never called. Without the guard of `inTransaction`, `npm run typecheck` reports the directive.
function _asyncBodyIsRefused(database: SqliteDatabase): void {
  // @ts-expect-error A transaction body is synchronous.
  inTransaction(database, async () => {});
}
