import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
  takeInbox,
  type WaitCause,
} from "../../src/dispatcher/dispatcher-store.js";
import {
  cancelMessage,
  closeDiscussion,
  insertMessage,
  type MessageSource,
  type NewMessage,
  readMessage,
  type StoredMessage,
} from "../../src/message/message-store.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { alignfirstHomeOf, makeTempDir } from "../helpers.js";

let home: string;
let database: SqliteDatabase;

beforeEach(async () => {
  home = makeTempDir("alignfirst-dispatcher-store-");
  database = await openStoreDatabase(alignfirstHomeOf(home));
});

afterEach(() => {
  database.close();
  rmSync(home, { recursive: true, force: true });
});

// A session that received a message, queued a run, and ended `days` ago.
function addEndedSession(dispatcherId: string, reason: EndReason, days: number): number {
  const id = openSession(database, dispatcherId, undefined);
  const eventIds = [addEvent(database, dispatcherId, "message", `Message of ${id}`)];
  succeed(id, eventIds, new Date());
  queueRun(database, { dispatcherSessionId: id, ticket: "7", prompt: "go" });
  endSession(database, id, reason);
  database.run(
    "UPDATE dispatcher_session SET ended_at = datetime('now', ?) WHERE id = ?",
    `-${days} days`,
    id,
  );
  return id;
}

function succeed(session: number, eventIds: number[], endedAt: Date): void {
  recordTurn(database, session, {
    sessionId: undefined,
    contextTokens: undefined,
    eventIds,
    endedAt,
  });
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

describe("takeInbox", () => {
  const START = Date.parse("2026-12-01T10:00:00Z");
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const SENDER = "claude:sender";
  let id: string;
  let address: string;

  beforeEach(() => {
    ({ id } = ensureDispatcher(database, "/project"));
    address = `assistant:${id}`;
  });

  const startPlus = (ms: number) => new Date(START + ms);
  const take = (ms: number, dispatcherId = id, opening?: string) =>
    takeInbox(database, dispatcherId, { form: "alignfirst", now: startPlus(ms), opening });

  function send(body: string, options: Partial<NewMessage> = {}): StoredMessage {
    const source: MessageSource = {
      kind: "session",
      address: SENDER,
      project: undefined,
      ticket: undefined,
    };
    const stored = insertMessage(
      database,
      { target: address, source, body, expiresAt: undefined, link: undefined, ...options },
      startPlus(0),
    );
    if (stored === undefined) throw new Error("the message was not stored");
    return stored;
  }

  function open(options: Partial<NewMessage> = {}): number {
    const { discussionId } = send("Hello", {
      link: { kind: "opening", opener: SENDER },
      ...options,
    });
    if (discussionId === undefined) throw new Error("no discussion was opened");
    return discussionId;
  }

  it("makes each waiting message a pending event once, with its text and its source", () => {
    const sent = [send("First"), send("Second")];
    send("For another", { target: "assistant:dddddddd" });

    const events = take(MINUTE);

    expect(events).toMatchObject([{ kind: "message" }, { kind: "message" }]);
    expect(events[0].body).toContain("First");
    expect(events[0].body).toContain(SENDER);
    expect(events[1].body).toContain("Second");
    expect(sent.map((message) => readMessage(database, message.id))).toMatchObject([
      { takenAt: startPlus(MINUTE), readAt: undefined },
      { takenAt: startPlus(MINUTE), readAt: undefined },
    ]);
    // The turn failed: its retry carries the same events.
    expect(take(2 * MINUTE)).toEqual(events);
  });

  it("leaves out a cancelled message", () => {
    cancelMessage(database, send("Never mind").id, undefined, startPlus(0));
    expect(take(MINUTE)).toEqual([]);
  });

  // A sender may cancel the only message while a usage limit holds the first turn.
  it("opens a loop with the given text once, when no message does", () => {
    cancelMessage(database, send("Never mind").id, undefined, startPlus(0));
    const events = take(MINUTE, id, "Opening");
    expect(events).toMatchObject([{ kind: "message", body: "Opening" }]);
    expect(take(2 * MINUTE, id, "Opening")).toEqual(events);
    const { id: other } = ensureDispatcher(database, "/other");
    send("Request", { target: `assistant:${other}` });
    expect(take(MINUTE, other, "Opening")).toHaveLength(1);
  });

  it("has its messages read once their turn has succeeded, and no later one", () => {
    const received = send("Received").id;
    const eventIds = take(MINUTE).map((event) => event.id);
    const later = send("Sent during the turn").id;

    succeed(openSession(database, id, undefined), eventIds, startPlus(2 * MINUTE));

    expect(readMessage(database, received)?.readAt).toEqual(startPlus(2 * MINUTE));
    expect(readMessage(database, later)?.readAt).toBeUndefined();
  });

  const closureEvents = (ms: number, dispatcherId = id) =>
    take(ms, dispatcherId).filter(({ kind }) => kind === "discussion");

  it.each([
    ["by the other side", 2 * MINUTE, SENDER],
    ["by itself", 31 * MINUTE, undefined],
  ])("tells once a discussion closed %s", (_name, at, side) => {
    const discussion = open();
    expect(closureEvents(MINUTE)).toEqual([]);
    if (side !== undefined) closeDiscussion(database, discussion, side, startPlus(at));

    const events = closureEvents(at);

    expect(events).toHaveLength(1);
    expect(events[0].body).toContain(SENDER);
    succeed(openSession(database, id, undefined), [events[0].id], startPlus(at));
    expect(closureEvents(at + MINUTE)).toEqual([]);
  });

  it("tells a closure to the side that did not cause it, between two dispatchers", () => {
    const other = ensureDispatcher(database, "/other").id;
    const opener = `assistant:${other}`;
    const discussion = open({ link: { kind: "opening", opener } });
    send("For the other", { target: opener });
    closeDiscussion(database, discussion, address, startPlus(MINUTE));
    expect(closureEvents(MINUTE)).toEqual([]);
    expect(closureEvents(MINUTE, other)).toHaveLength(1);
  });

  it("leaves a closure alone in wait of another event", () => {
    const discussion = open({
      target: "agent:bbbbbbbb",
      link: { kind: "opening", opener: address },
    });
    closeDiscussion(database, discussion, "agent:bbbbbbbb", startPlus(MINUTE));
    expect(take(MINUTE)).toEqual([]);
    addEvent(database, id, "watch", "[issue-7] comment");
    expect(take(MINUTE).map(({ kind }) => kind)).toEqual(["watch", "discussion"]);
  });

  // Its event may have been pruned with the session that received it.
  it.each([
    [89, 1],
    [91, 0],
  ])("tells a closure %i days old: %i event", (days, count) => {
    const discussion = open();
    closeDiscussion(database, discussion, SENDER, startPlus(0));
    expect(closureEvents(days * DAY)).toHaveLength(count);
  });
});
