import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureDispatcher } from "../../src/dispatcher/dispatcher-store.js";
import { dispatcherLockPath } from "../../src/dispatcher/start-place.js";
import {
  cancelMessage,
  closeDiscussion,
  insertMessage,
  type MessageLink,
  type MessageSource,
  type NewMessage,
  readMessage,
  receiveMessages,
  type StoredMessage,
  takeMessages,
} from "../../src/message/message-store.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import type { DiscussionReading } from "../../src/watch/events.js";
import { readDiscussionSource, readMessageSource } from "../../src/watch/sources/inbox.js";
import { alignfirstHomeOf, makeTempDir } from "../helpers.js";

const START = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ALICE = "assistant:aaaaaaaa";
const BOB = "agent:bbbbbbbb";

let home: string;
let database: SqliteDatabase;
let now: number;
let releaseLock: (() => void) | undefined;

beforeEach(async () => {
  home = makeTempDir("alignfirst-watch-inbox-");
  database = await openStoreDatabase(alignfirstHomeOf(home));
  now = START;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  releaseLock?.();
  releaseLock = undefined;
  database.close();
  rmSync(home, { recursive: true, force: true });
});

function send(from: string, to: string, options: Partial<NewMessage> = {}): StoredMessage {
  const stored = insertMessage(
    database,
    {
      target: to,
      source: sourceOf(from),
      body: "Hello",
      expiresAt: new Date(now + 24 * HOUR),
      link: undefined,
      ...options,
    },
    new Date(now),
  );
  if (stored === undefined) throw new Error("the discussion is closed");
  return stored;
}

function sourceOf(address: string): MessageSource {
  const kind = address === ALICE ? "assistant" : "agent";
  return { kind, address, project: undefined, ticket: undefined };
}

function replyTo(id: number): MessageLink {
  const to = readMessage(database, id);
  if (to === undefined) throw new Error(`no message ${id}`);
  return { kind: "reply", to };
}

describe("a message source", () => {
  /** The types of the event that ends the plain watch, then the one with `--answer`. */
  async function endsOf(id: number): Promise<(string | undefined)[]> {
    const context = {
      env: {},
      alignfirstHome: alignfirstHomeOf(home),
      owner: ALICE,
      form: "alignfirst",
    };
    const readings = await Promise.all(
      [false, true].map((answer) => readMessageSource({ kind: "message", id, answer }, context)),
    );
    return readings.map(({ end }) => end?.type);
  }

  it("reports nothing while the message waits, then its expiry", async () => {
    const { id } = send(ALICE, BOB);
    now = START + 24 * HOUR - 1_000;
    expect(await endsOf(id)).toEqual([undefined, undefined]);
    now = START + 24 * HOUR;
    expect(await endsOf(id)).toEqual(["expired", "expired"]);
  });

  it("reports a cancelled message", async () => {
    const { id } = send(ALICE, BOB);
    cancelMessage(database, id, ALICE, new Date(now));
    expect(await endsOf(id)).toEqual(["cancelled", "cancelled"]);
  });

  it("reports the read, or with --answer the 30 minutes that follow without an answer", async () => {
    const { id } = send(ALICE, BOB);
    now += HOUR;
    receiveMessages(database, BOB, new Date(now));
    now += 30 * MINUTE - 1_000;
    expect(await endsOf(id)).toEqual(["read", undefined]);
    now += 1_000;
    expect(await endsOf(id)).toEqual(["read", "unanswered"]);
  });

  it("reports the answer, with its number", async () => {
    const { id } = send(ALICE, BOB);
    receiveMessages(database, BOB, new Date(now));
    const answer = send(BOB, ALICE, { link: replyTo(id) });
    now += HOUR;
    expect(await endsOf(id)).toEqual(["answered", "answered"]);
    const context = {
      env: {},
      alignfirstHome: alignfirstHomeOf(home),
      owner: ALICE,
      form: "alignfirst",
    };
    const { end } = await readMessageSource({ kind: "message", id, answer: true }, context);
    expect(end?.summary).toContain(`message ${answer.id} `);
  });

  describe("to a dispatcher", () => {
    let id: number;
    let dispatcherId: string;

    beforeEach(() => {
      dispatcherId = ensureDispatcher(database, "/project").id;
      id = send(ALICE, `assistant:${dispatcherId}`, { expiresAt: undefined }).id;
    });

    function startSupervisor(): void {
      const lock = acquirePidLock(dispatcherLockPath(alignfirstHomeOf(home), dispatcherId));
      if (lock.kind !== "acquired") throw new Error("the lock is busy");
      releaseLock = () => lock.release();
    }

    it.each(["unread", "taken"])("reports an %s message without a supervisor", async (state) => {
      if (state === "taken") takeMessages(database, `assistant:${dispatcherId}`, new Date(now));
      expect(await endsOf(id)).toEqual(["unread", "unread"]);
      startSupervisor();
      expect(await endsOf(id)).toEqual([undefined, undefined]);
    });

    it("reports a message still unread after 24 hours, whatever the supervisor", async () => {
      startSupervisor();
      now = START + 24 * HOUR - 1_000;
      expect(await endsOf(id)).toEqual([undefined, undefined]);
      now = START + 24 * HOUR;
      expect(await endsOf(id)).toEqual(["unread", "unread"]);
    });
  });
});

describe("a discussion source", () => {
  let id: number;
  let first: number;

  beforeEach(() => {
    const { id: messageId, discussionId } = send(ALICE, BOB, {
      link: { kind: "opening", opener: ALICE },
    });
    if (discussionId === undefined) throw new Error("no discussion");
    id = discussionId;
    first = messageId;
  });

  function read(owner: string, reads = false): Promise<DiscussionReading> {
    const context = { env: {}, alignfirstHome: alignfirstHomeOf(home), owner, form: "alignfirst" };
    return readDiscussionSource({ kind: "discussion", id, reads }, context);
  }

  it("gives each side the unread messages of the other, within the discussion", async () => {
    send(ALICE, BOB);
    const answer = send(BOB, ALICE, { link: { kind: "discussion", id } });
    expect(await read(BOB)).toMatchObject({ unread: [first], read: [] });
    expect(await read(ALICE)).toMatchObject({ unread: [answer.id], read: [] });
  });

  it("gives the messages that the other side has read with --reads only", async () => {
    receiveMessages(database, BOB, new Date(now));
    expect(await read(ALICE, true)).toMatchObject({ unread: [], read: [first] });
    expect(await read(ALICE)).toMatchObject({ read: [] });
    expect(await read(BOB, true)).toMatchObject({ unread: [], read: [] });
  });

  // The dispatchers and the agents of the account write the same store.
  it("is read while another process holds the write lock", async () => {
    database.exec("BEGIN IMMEDIATE");
    try {
      expect(await read(BOB)).toMatchObject({ unread: [first] });
    } finally {
      database.exec("ROLLBACK");
    }
  });

  it("is closed by the other side", async () => {
    expect((await read(BOB)).closed).toBeUndefined();
    closeDiscussion(database, id, ALICE, new Date(now));
    expect((await read(BOB)).closed).toEqual(expect.any(String));
  });

  it("is closed after 30 minutes without a message", async () => {
    now = START + 30 * MINUTE;
    expect((await read(BOB)).closed).toBeUndefined();
    now += 1_000;
    expect((await read(BOB)).closed).toEqual(expect.any(String));
  });
});
