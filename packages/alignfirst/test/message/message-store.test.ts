import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  cancelMessage,
  closeDiscussion,
  discussionClosure,
  insertMessage,
  listMessages,
  listReceivableMessages,
  type MessageRow,
  messageState,
  type NewMessage,
  readAnswer,
  readDiscussion,
  readMessage,
  receiveMessages,
  type StoredMessage,
  takeMessages,
} from "../../src/message/message-store.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { alignfirstHomeOf, makeTempDir } from "../helpers.js";

const START = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SENDER = "assistant:aaaaaaaa";
const TARGET = "agent:bbbbbbbb";

let home: string;
let database: SqliteDatabase;

beforeEach(async () => {
  home = makeTempDir("alignfirst-message-store-");
  database = await openStoreDatabase(alignfirstHomeOf(home));
});

afterEach(() => {
  database.close();
  rmSync(home, { recursive: true, force: true });
});

function startPlus(ms: number): Date {
  return new Date(START + ms);
}

function send(options: Partial<NewMessage> = {}, now = startPlus(0)): StoredMessage {
  const stored = insertMessage(
    database,
    {
      target: TARGET,
      source: { kind: "assistant", address: SENDER, project: undefined, ticket: undefined },
      body: "Hello",
      expiresAt: undefined,
      link: undefined,
      ...options,
    },
    now,
  );
  if (stored === undefined) throw new Error("the message was not stored");
  return stored;
}

/** Reads the messages of an address; returns their IDs. */
function receive(address: string, now: Date): number[] {
  return receiveMessages(database, address, now).map(({ message }) => message.id);
}

function open(now = startPlus(0)): number {
  const { discussionId } = send({ link: { kind: "opening", opener: SENDER } }, now);
  if (discussionId === undefined) throw new Error("no discussion was opened");
  return discussionId;
}

function stored(id: number): MessageRow {
  const message = readMessage(database, id);
  if (message === undefined) throw new Error(`no message ${id}`);
  return message;
}

describe("the state of a message", () => {
  // Each row adds a mark: the state follows the first rule that matches.
  it("follows the precedence of the marks", () => {
    const base = { ...stored(send().id), expiresAt: startPlus(DAY) };
    const now = startPlus(DAY);
    const marks: [string, Partial<MessageRow>][] = [
      ["unread", { expiresAt: startPlus(DAY + 1000) }],
      ["expired", { expiresAt: startPlus(DAY) }],
      ["taken", { takenAt: startPlus(1) }],
      ["read", { readAt: startPlus(2) }],
      ["answered", { answered: true }],
      ["cancelled", { cancelledAt: startPlus(3) }],
    ];
    let message = base;
    for (const [state, mark] of marks) {
      message = { ...message, ...mark };
      expect(messageState(message, now)).toBe(state);
    }
  });

  it("is answered once a reply is stored", () => {
    const { id } = send();
    send({ target: SENDER, link: { kind: "reply", to: stored(id) } });
    expect(messageState(stored(id), startPlus(0))).toBe("answered");
  });

  it("is not answered by a cancelled reply", () => {
    const { id } = send();
    const reply = send({ target: SENDER, link: { kind: "reply", to: stored(id) } });
    cancelMessage(database, reply.id, undefined, startPlus(0));
    expect(messageState(stored(id), startPlus(0))).toBe("unread");
  });

  describe("in a discussion", () => {
    const now = startPlus(10 * MINUTE);
    const stateOf = (id: number) => messageState(stored(id), now);

    function sendIn(id: number, from: string, at: Date): number {
      const source = { ...stored(1).source, address: from };
      const target = from === SENDER ? TARGET : SENDER;
      return send({ source, target, link: { kind: "discussion", id } }, at).id;
    }

    it("is answered by the next message of the side that has read it", () => {
      const id = open();
      const second = sendIn(id, SENDER, startPlus(MINUTE));
      receive(TARGET, startPlus(2 * MINUTE));
      const unread = sendIn(id, SENDER, startPlus(3 * MINUTE));
      expect([1, second, unread].map(stateOf)).toEqual(["read", "read", "unread"]);

      const answer = sendIn(id, TARGET, startPlus(4 * MINUTE));

      expect([1, second, unread].map(stateOf)).toEqual(["answered", "answered", "unread"]);
      expect(readAnswer(database, 1)?.id).toBe(answer);
    });

    it("is not answered by a message sent before the read, nor by its own sender", () => {
      const id = open();
      sendIn(id, TARGET, startPlus(MINUTE));
      // The store keeps the dates to the second.
      receive(TARGET, startPlus(MINUTE));
      sendIn(id, SENDER, startPlus(3 * MINUTE));
      expect(stateOf(1)).toBe("read");
    });

    // It answers during the turn that took the message, whose success alone marks it read.
    it("is answered by a dispatcher during its turn", () => {
      const id = open();
      takeMessages(database, TARGET, startPlus(MINUTE));
      sendIn(id, TARGET, startPlus(2 * MINUTE));
      expect(stateOf(1)).toBe("answered");
    });
  });
});

describe("the unread messages", () => {
  it("are those of the address, oldest first, until they are marked read", () => {
    const ids = [send(), send()].map(({ id }) => id);
    const other = send({ target: SENDER }).id;
    const received = receive(TARGET, startPlus(MINUTE));
    expect(received).toEqual(ids);
    expect(stored(ids[0]).readAt).toEqual(startPlus(MINUTE));
    expect(receive(TARGET, startPlus(MINUTE))).toEqual([]);
    expect(stored(other).readAt).toBeUndefined();
  });

  it("leave out the expired and the cancelled ones", () => {
    send({ expiresAt: startPlus(MINUTE) });
    cancelMessage(database, send().id, undefined, startPlus(0));
    const kept = send({ expiresAt: startPlus(MINUTE + 1000) }).id;
    const received = receive(TARGET, startPlus(MINUTE));
    expect(received).toEqual([kept]);
  });

  // A dispatcher resumes an assistant for these messages: one that no check prints would cost a run
  // that finds nothing.
  it("are listed as the next check would print them", () => {
    send();
    receive(TARGET, startPlus(0));
    send();
    takeMessages(database, TARGET, startPlus(0));
    cancelMessage(database, send().id, undefined, startPlus(0));
    send({ expiresAt: startPlus(MINUTE) });
    send({ target: SENDER });
    const waiting = send({ expiresAt: startPlus(MINUTE + 1000) }).id;
    const listed = listReceivableMessages(database, TARGET, startPlus(MINUTE));
    expect(listed.map(({ id }) => id)).toEqual([waiting]);
    expect(receive(TARGET, startPlus(MINUTE))).toEqual([waiting]);
  });
});

describe("a discussion", () => {
  function closureAt(id: number, now: Date) {
    const discussion = readDiscussion(database, id);
    if (discussion === undefined) throw new Error(`no discussion ${id}`);
    return discussionClosure(discussion, now);
  }

  it("closes by itself once 30 minutes have passed without a message", () => {
    const id = open();
    expect(closureAt(id, startPlus(30 * MINUTE))).toBeUndefined();
    expect(closureAt(id, startPlus(30 * MINUTE + 1000))).toEqual({
      at: startPlus(30 * MINUTE),
      by: undefined,
    });
  });

  it.each(["discussion", "reply"] as const)("stays open after a message sent by %s", (kind) => {
    const id = open();
    const to = listMessages(database)[0];
    const link = kind === "reply" ? { kind, to } : { kind, id };
    const answer = send({ target: SENDER, link }, startPlus(20 * MINUTE));
    expect(answer.discussionId).toBe(id);
    expect(closureAt(id, startPlus(50 * MINUTE))).toBeUndefined();
  });

  it("takes no message once closed, and a reply to one of its messages stays outside", () => {
    const id = open();
    const to = listMessages(database)[0];
    closeDiscussion(database, id, TARGET, startPlus(MINUTE));
    expect(closureAt(id, startPlus(MINUTE))).toEqual({ at: startPlus(MINUTE), by: TARGET });
    const message = { target: SENDER, source: to.source, body: "Late", expiresAt: undefined };
    const refused = insertMessage(
      database,
      { ...message, link: { kind: "discussion", id } },
      startPlus(MINUTE),
    );
    expect(refused).toBeUndefined();
    expect(listMessages(database)).toHaveLength(1);
    const reply = send({ target: SENDER, link: { kind: "reply", to } }, startPlus(MINUTE));
    expect(reply.discussionId).toBeUndefined();
  });

  it("keeps the closure by itself: no side closes it afterwards", () => {
    const id = open();
    expect(closeDiscussion(database, id, SENDER, startPlus(31 * MINUTE))).toBe(false);
    expect(closureAt(id, startPlus(31 * MINUTE))?.by).toBeUndefined();
  });
});

describe("the pruning of a send", () => {
  it("deletes what ended more than 90 days ago, and keeps an unread message without expiry", () => {
    const read = send().id;
    receive(TARGET, startPlus(0));
    const cancelled = send().id;
    cancelMessage(database, cancelled, undefined, startPlus(0));
    const expired = send({ expiresAt: startPlus(0) }).id;
    const unread = send({ target: "assistant:dddddddd" }).id;
    const recent = send({ expiresAt: startPlus(2 * DAY) }).id;

    const at90 = send({}, startPlus(90 * DAY)).id;
    expect(listMessages(database).map(({ id }) => id)).toEqual([
      read,
      cancelled,
      expired,
      unread,
      recent,
      at90,
    ]);
    const at91 = send({}, startPlus(91 * DAY)).id;
    expect(listMessages(database).map(({ id }) => id)).toEqual([unread, recent, at90, at91]);
  });

  it("deletes a discussion closed for 90 days once it holds no message", () => {
    const emptied = open();
    receive(TARGET, startPlus(0));
    const holding = open();
    send({}, startPlus(91 * DAY));
    expect(readDiscussion(database, emptied)).toBeUndefined();
    expect(readDiscussion(database, holding)).toBeDefined();
  });

  // Sessions, watches and events hold the ID of a pruned discussion.
  it("frees no discussion ID", () => {
    const pruned = open();
    receive(TARGET, startPlus(0));
    send({}, startPlus(91 * DAY));
    expect(readDiscussion(database, pruned)).toBeUndefined();
    expect(open(startPlus(91 * DAY))).toBeGreaterThan(pruned);
  });
});
