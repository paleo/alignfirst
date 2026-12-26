import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  addEvent,
  type EndReason,
  endSession,
  endWait,
  ensureDispatcher,
  listDeliveredMessages,
  listOpenWaits,
  listRuns,
  listSessions,
  openSession,
  openWait,
  planAttempt,
  pruneDispatchers,
  queueRun,
  readRun,
  recordAttempt,
  recordTurn,
  requeueRun,
  startRun,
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

// The pruning runs at each start: a wait deleted before its attempts would stop every run.
it("prunes a wait 90 days after its end, with its attempts", () => {
  const { id } = ensureDispatcher(database, "/project");
  const [, recent] = [91, 89].map((days) => {
    const at = new Date(Date.now() - days * 24 * 3_600_000);
    const wait = openWait(database, id, { cause: "usage_limit", reason: "refused", startedAt: at });
    recordAttempt(database, wait, { kind: "probe", result: "passed", attemptedAt: at });
    endWait(database, wait, "passed", at);
    return wait;
  });

  pruneDispatchers(database);

  expect(database.all("SELECT id FROM dispatcher_wait")).toEqual([{ id: recent }]);
  expect(database.all("SELECT wait_id FROM dispatcher_attempt")).toEqual([{ wait_id: recent }]);
});

// The next `dispatcher run` must find the usage limit, with a probe to make at once. The retries
// of a failed turn end with the supervisor.
it.each<[WaitCause, boolean]>([
  ["failed_turn", false],
  ["usage_limit", true],
])("at the end of the supervisor, a %s wait stays open: %s", (cause, staysOpen) => {
  const { id } = ensureDispatcher(database, "/project");
  const startedAt = new Date("2026-12-01T10:00:00Z");
  const wait = openWait(database, id, { cause, reason: "exit reason error", startedAt });
  planAttempt(database, wait, new Date("2026-12-01T10:15:00Z"), undefined);

  suspendWait(database, id, new Date("2026-12-01T10:05:00Z"));

  expect(listOpenWaits(database, id)).toMatchObject(
    staysOpen ? [{ nextAttemptAt: undefined }] : [],
  );
});

// The read of the ticket at the end of the run must still cover its first attempt.
it("keeps the queue time of a run that returns to the queue", () => {
  const { id } = ensureDispatcher(database, "/project");
  const dispatcherSessionId = openSession(database, id, undefined);
  const run = queueRun(database, { dispatcherSessionId, ticket: "7", prompt: "go" });
  database.run(
    "UPDATE dispatcher_run SET requested_at = datetime('now', '-1 hour') WHERE id = ?",
    run,
  );
  const queuedAt = readRun(database, run)?.requestedAt;
  startRun(database, run);

  requeueRun(database, run, { assistantSessionId: "s-7", prompt: "go on" });

  expect(queuedAt).toBeDefined();
  expect(readRun(database, run)?.requestedAt).toEqual(queuedAt);
});
