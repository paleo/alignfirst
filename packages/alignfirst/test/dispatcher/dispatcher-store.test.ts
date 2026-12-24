import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  addEvent,
  type EndReason,
  endSession,
  ensureDispatcher,
  findLastWait,
  findOpenWait,
  listDeliveredMessages,
  listRuns,
  listSessions,
  openSession,
  openWait,
  planAttempt,
  pruneDispatchers,
  queueRun,
  recordTurn,
  suspendWait,
  type WaitCause,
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
  const finished = [addEndedSession(id, "context", 92), addEndedSession(id, "done", 91)];
  const requested = addEndedSession(id, "context", 91);
  const recent = addEndedSession(id, "stopped", 89);

  const deleted = pruneDispatchers(database);

  // Their logs go with them.
  expect(deleted.map((session) => session.id).sort()).toEqual(finished);
  expect(listSessions(database, id).map((session) => session.id)).toEqual([requested, recent]);
  expect(listRuns(database, id).map((run) => run.dispatcherSessionId)).toEqual([recent]);
  expect(listDeliveredMessages(database, id).map(({ body }) => body)).toEqual([
    `Message of ${requested}`,
    `Message of ${recent}`,
  ]);
});

// The next `dispatcher run` must find the usage limit, and must not find the retries of a run that
// has ended: they count from the first successful turn of a run.
it.each<[WaitCause, object, boolean]>([
  ["failed_turn", { endReason: "stopped", nextAttemptAt: undefined }, false],
  ["usage_limit", { endReason: undefined, nextAttemptAt: undefined }, true],
])("at the end of the supervisor, a %s wait becomes %o", (cause, expected, staysOpen) => {
  const { id } = ensureDispatcher(database, "/project");
  const startedAt = new Date("2026-12-01T10:00:00Z");
  const wait = openWait(database, id, { cause, reason: "exit reason error", startedAt });
  planAttempt(database, wait.id, new Date("2026-12-01T10:15:00Z"), undefined);

  suspendWait(database, id, new Date("2026-12-01T10:05:00Z"));

  expect(findLastWait(database, id)).toMatchObject(expected);
  expect(findOpenWait(database, id) !== undefined).toBe(staysOpen);
});
