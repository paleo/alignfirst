import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  addEvent,
  type EndReason,
  endSession,
  ensureDispatcher,
  listDeliveredMessages,
  listRuns,
  listSessions,
  openSession,
  pruneDispatchers,
  queueRun,
  recordTurn,
} from "../../src/dispatcher/dispatcher-store.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { makeTempDir } from "../helpers.js";

let home: string;
let database: SqliteDatabase;

beforeEach(async () => {
  home = makeTempDir("alignfirst-dispatcher-store-");
  database = await openStoreDatabase(home);
});

afterEach(() => {
  database.close();
  rmSync(home, { recursive: true, force: true });
});

// A session that received a message, queued a run, and ended `days` ago.
function addEndedSession(dispatcherId: string, reason: EndReason, days: number): number {
  const id = openSession(database, dispatcherId, undefined);
  const eventIds = [addEvent(database, dispatcherId, "message", `Message of ${id}`)];
  recordTurn(database, id, { sessionId: undefined, contextTokens: undefined, eventIds });
  queueRun(database, { dispatcherSessionId: id, ticket: "7", prompt: "go" });
  endSession(database, id, reason);
  database.run(
    "UPDATE dispatcher_session SET ended_at = datetime('now', ?) WHERE id = ?",
    `-${days} days`,
    id,
  );
  return id;
}

it("prunes a finished loop after 90 days, and keeps the messages of an unfinished one", () => {
  const { id } = ensureDispatcher(database, "/project");
  addEndedSession(id, "context", 92);
  addEndedSession(id, "done", 91);
  const requested = addEndedSession(id, "context", 91);
  const recent = addEndedSession(id, "stopped", 89);

  pruneDispatchers(database);

  expect(listSessions(database, id).map((session) => session.id)).toEqual([requested, recent]);
  expect(listRuns(database, id).map((run) => run.dispatcherSessionId)).toEqual([recent]);
  expect(listDeliveredMessages(database, id).map(({ body }) => body)).toEqual([
    `Message of ${requested}`,
    `Message of ${recent}`,
  ]);
});
