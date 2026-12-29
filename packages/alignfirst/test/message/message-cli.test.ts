import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../../src/cli.js";
import { type Activity, type ActivityInput, openActivity } from "../../src/activity.js";
import {
  ensureDispatcher,
  listOpenWaits,
  openWait,
  planAttempt,
} from "../../src/dispatcher/dispatcher-store.js";
import { dispatcherLockPath } from "../../src/dispatcher/start-place.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import { storePath, withStoreDatabase } from "../../src/store/database.js";
import { openSqlite, type SqliteDatabase } from "../../src/store/sqlite.js";
import { readTemplate } from "../../src/templates.js";
import { alignfirstHomeOf, makeTempDir, runMain, writeSettings } from "../helpers.js";
import { makeRepository, useProjectFixtures } from "../project/fixtures.js";

const START = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TERMINAL: NodeJS.ProcessEnv = {};
const ALICE: NodeJS.ProcessEnv = { ALIGNFIRST_ASSISTANT_ID: "aaaaaaaa" };
const ALICE_ADDRESS = "assistant:aaaaaaaa";
const BOB: NodeJS.ProcessEnv = {
  ALIGNFIRST_DELEGATED_AGENT: "1",
  ALIGNFIRST_AGENT_ID: "bbbbbbbb",
};
const BOB_ADDRESS = "agent:bbbbbbbb";
const CAROL: NodeJS.ProcessEnv = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "carol" };
const CAROL_ADDRESS = "claude:carol";

let base: string;
let home: string;
let project: string;
let dispatcherId: string;
let now: number;
let activities: Activity[];

useProjectFixtures();

beforeEach(async () => {
  base = makeTempDir("alignfirst-message-");
  home = join(base, "home");
  project = makeRepository(base, "project");
  activities = [];
  now = START;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  writeSettings(home, { awareness: true });
  dispatcherId = await useStore((database) => ensureDispatcher(database, project).id);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const activity of activities) activity.close();
  rmSync(base, { recursive: true, force: true });
});

function useStore<T>(action: (database: SqliteDatabase) => T): Promise<T> {
  return withStoreDatabase(alignfirstHomeOf(home), action);
}

/** Gives the store the schema version of another release, and returns the one it had. */
async function setSchemaVersion(version: number): Promise<number> {
  const database = await openSqlite(storePath(alignfirstHomeOf(home)));
  try {
    const previous = database.get("PRAGMA user_version")?.user_version;
    if (typeof previous !== "number") throw new Error("the store has no schema version");
    database.exec(`PRAGMA user_version = ${version}`);
    return previous;
  } finally {
    database.close();
  }
}

function run(env: NodeJS.ProcessEnv, ...args: string[]) {
  return runMain(["message", ...args], { cwd: project, home, env });
}

function dispatcherEnv(): NodeJS.ProcessEnv {
  return { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: dispatcherId, ALIGNFIRST_DISPATCHER: "1" };
}

/** Sends a message that must be accepted; returns it as the list gives it. */
async function send(env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = await run(env, "send", "-m", "Hello", ...args);
  expect(result.code, result.stderr).toBe(0);
  const message = (await listAll()).at(-1);
  expect(result.stdout.split("\n", 1)[0]).toContain(`${message.id}`);
  expect(result.stdout.split("\n", 1)[0]).toContain(message.target);
  return message;
}

/** Sends a message that must be refused, and stores nothing; returns the error. */
async function refuseSend(env: NodeJS.ProcessEnv, ...args: string[]): Promise<string> {
  const before = await listAll();
  const result = await run(env, "send", "-m", "Hello", ...args);
  expect(result.code).toBe(1);
  expect(await listAll()).toEqual(before);
  return result.stderr;
}

async function listAll() {
  const result = await run(TERMINAL, "list", "--all", "--json");
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout).messages;
}

function startRun(input: Partial<ActivityInput>): void {
  activities.push(
    openActivity(alignfirstHomeOf(home), {
      kind: "assistant",
      owner: null,
      assistantId: null,
      agentId: null,
      cwd: project,
      ticket: null,
      sessionFile: null,
      ...input,
    }),
  );
}

function writeSessionFile(fields: Record<string, string>): string {
  const path = join(base, "session.md");
  const lines = Object.entries(fields).map(([name, value]) => `${name}: ${value}\n`);
  writeFileSync(path, `---\n${lines.join("")}---\n`);
  return path;
}

describe("message send", () => {
  it("records the source from the environment of the sender", async () => {
    startRun({ assistantId: "aaaaaaaa", ticket: "7" });
    expect(await send(ALICE, "--to", CAROL_ADDRESS)).toMatchObject({
      target: CAROL_ADDRESS,
      source: { kind: "assistant", address: ALICE_ADDRESS, project, ticket: "7" },
    });
    expect((await send(dispatcherEnv(), "--to", CAROL_ADDRESS)).source).toMatchObject({
      kind: "dispatcher",
      address: `assistant:${dispatcherId}`,
    });
    expect((await send(TERMINAL, "--to", CAROL_ADDRESS)).source).toEqual({
      kind: "none",
      address: null,
      project,
      ticket: null,
    });
  });

  it.each([
    ["no target", []],
    ["two targets", ["--to", CAROL_ADDRESS, "--ticket", "7"]],
    ["a blank message", ["--to", CAROL_ADDRESS, "-m", " "]],
  ])("refuses %s", async (_name, args) => {
    await refuseSend(ALICE, ...args);
  });

  it("refuses a message to its own sender", async () => {
    expect(await refuseSend(ALICE, "--to", ALICE_ADDRESS)).toContain("own sender");
  });

  it("expires after 24 hours, or after --expires", async () => {
    const byDefault = await send(ALICE, "--to", CAROL_ADDRESS);
    expect(Date.parse(byDefault.expiresAt)).toBe(START + 24 * HOUR);
    const chosen = await send(ALICE, "--to", CAROL_ADDRESS, "--expires", "5m");
    expect(Date.parse(chosen.expiresAt)).toBe(START + 5 * MINUTE);
    now = START + 5 * MINUTE;
    expect((await listAll()).map(({ state }: { state: string }) => state)).toEqual([
      "unread",
      "expired",
    ]);
  });

  describe("--dispatcher", () => {
    it("reaches the dispatcher of the main worktree of a path, without expiry", async () => {
      mkdirSync(join(project, "sub"));
      const address = `assistant:${dispatcherId}`;
      expect(await send(ALICE, "--dispatcher", "sub")).toMatchObject({
        target: address,
        expiresAt: null,
      });
      // Its address leads to the same dispatcher.
      expect(await send(ALICE, "--to", address)).toMatchObject({ expiresAt: null });
      expect(await refuseSend(ALICE, "--dispatcher", ".", "--expires", "1h")).toContain(
        "--expires",
      );
    });

    it("lists the dispatchers of the store when none ever ran there", async () => {
      const other = makeRepository(base, "other");
      const error = await refuseSend(ALICE, "--dispatcher", other);
      expect(error).toContain(other);
      expect(error).toContain(dispatcherId);
      expect(error).toContain(project);
    });

    it("starts the planned attempt of a wait at once while a supervisor runs", async () => {
      const planned = new Date(START + HOUR);
      const nextAttempt = () =>
        useStore((database) => listOpenWaits(database, dispatcherId)[0].nextAttemptAt?.getTime());
      await useStore((database) => {
        const startedAt = new Date(START);
        const wait = { cause: "usage_limit", reason: "limit", startedAt } as const;
        planAttempt(database, openWait(database, dispatcherId, wait), planned, undefined);
      });
      await send(ALICE, "--dispatcher", ".");
      expect(await nextAttempt()).toBe(planned.getTime());
      const lock = acquirePidLock(dispatcherLockPath(alignfirstHomeOf(home), dispatcherId));
      if (lock.kind !== "acquired") throw new Error("the lock is busy");
      try {
        await send(ALICE, "--dispatcher", ".");
      } finally {
        lock.release();
      }
      expect(await nextAttempt()).toBe(START);
    });
  });

  describe("--ticket", () => {
    it("reaches the only assistant that runs on the ticket", async () => {
      startRun({ assistantId: "aaaaaaaa", ticket: "7", cwd: "/elsewhere" });
      startRun({ assistantId: "cccccccc", ticket: "8" });
      startRun({ kind: "agent", agentId: "bbbbbbbb", ticket: "7" });
      expect(await send(TERMINAL, "--ticket", "7")).toMatchObject({ target: ALICE_ADDRESS });
      expect(await refuseSend(TERMINAL, "--ticket", "9")).toContain("9");
    });

    // A ticket ID repeats across the projects of an AlignFirst home.
    it("reaches, from a dispatcher, only an assistant that this dispatcher started", async () => {
      startRun({ assistantId: "cccccccc", ticket: "7", cwd: "/elsewhere" });
      await refuseSend(dispatcherEnv(), "--ticket", "7");
      startRun({ assistantId: "aaaaaaaa", ticket: "7", owner: `assistant:${dispatcherId}` });
      expect(await send(dispatcherEnv(), "--ticket", "7")).toMatchObject({ target: ALICE_ADDRESS });
    });

    // A dispatcher runs this command as its guide writes it: a value that the CLI refuses stops
    // every relay of a comment.
    it("accepts the command that the dispatcher guide gives for a comment", async () => {
      const guide = readTemplate("assistant/playbook/dispatcher.md");
      const [, command] = /`\{\{CMD\}\} message (send --ticket [^`]+)`/.exec(guide) ?? [];
      expect(command).toBeDefined();
      const file = join(base, "comment.md");
      writeFileSync(file, "The user posted a comment.");
      const args = command.replace("<TICKET_ID>", "7").replace("<path>", file).split(" ");
      startRun({ assistantId: "aaaaaaaa", ticket: "7", owner: `assistant:${dispatcherId}` });
      const result = await run(dispatcherEnv(), ...args);
      expect(result.code, result.stderr).toBe(0);
      expect((await listAll()).at(-1)).toMatchObject({ target: ALICE_ADDRESS });
    });

    it("lists the matches when several assistants run on the ticket", async () => {
      startRun({ assistantId: "aaaaaaaa", ticket: "7", cwd: "/first" });
      startRun({ assistantId: "cccccccc", ticket: "7", cwd: "/second" });
      const error = await refuseSend(TERMINAL, "--ticket", "7");
      for (const data of [ALICE_ADDRESS, "/first", "assistant:cccccccc", "/second"]) {
        expect(error).toContain(data);
      }
    });
  });

  describe("--agent", () => {
    const RUNNING = { status: "running", role: "agent", agentId: "bbbbbbbb" };

    it("reaches the agent of a session file while its run lasts", async () => {
      startRun({ kind: "agent", agentId: "bbbbbbbb" });
      const file = writeSessionFile(RUNNING);
      expect(await send(ALICE, "--agent", file)).toMatchObject({ target: BOB_ADDRESS });
    });

    it.each([
      ["of an assistant", { ...RUNNING, role: "assistant" }, "assistant"],
      ["of a run that has ended", { ...RUNNING, status: "succeeded" }, "ended"],
      ["without an agent ID", { status: "running", role: "agent" }, "agent ID"],
      // Killed, it left its file as it was.
      ["of a run that is gone", { ...RUNNING, agentId: "eeeeeeee" }, "agent:eeeeeeee"],
    ])("refuses a file %s", async (_name, fields, reason) => {
      startRun({ kind: "agent", agentId: "bbbbbbbb" });
      expect(await refuseSend(ALICE, "--agent", writeSessionFile(fields))).toContain(reason);
    });

    it("refuses a file that is no session file", async () => {
      const file = join(project, "README.md");
      expect(await refuseSend(ALICE, "--agent", file)).toContain(file);
    });
  });

  describe("--to", () => {
    it("refuses a text that is no address", async () => {
      for (const address of ["aaaaaaaa", "assistant:", "openclaw:1", "terminal"]) {
        expect(await refuseSend(ALICE, "--to", address)).toContain(`"${address}"`);
      }
    });

    it("tells the expiry when no such run is live", async () => {
      const expiry = new Date(START + 24 * HOUR).toISOString();
      const absent = await run(ALICE, "send", "--to", BOB_ADDRESS, "-m", "Hello");
      expect(absent.stdout).toContain(expiry);
      startRun({ kind: "agent", agentId: "bbbbbbbb" });
      const live = await run(ALICE, "send", "--to", BOB_ADDRESS, "-m", "Hello");
      const interactive = await run(ALICE, "send", "--to", CAROL_ADDRESS, "-m", "Hello");
      for (const { code, stdout } of [live, interactive]) {
        expect(code).toBe(0);
        expect(stdout).not.toContain(expiry);
      }
    });
  });

  describe("--reply-to", () => {
    it("reaches the sender, and answers its message", async () => {
      const { id } = await send(ALICE, "--to", BOB_ADDRESS);
      expect(await send(BOB, "--reply-to", `${id}`)).toMatchObject({
        target: ALICE_ADDRESS,
        replyTo: id,
      });
      expect((await listAll())[0].state).toBe("answered");
    });

    it("refuses a message sent to another session, or by a sender without an address", async () => {
      const { id } = await send(ALICE, "--to", BOB_ADDRESS);
      expect(await refuseSend(CAROL, "--reply-to", `${id}`)).toContain(BOB_ADDRESS);
      const { id: anonymous } = await send(TERMINAL, "--to", BOB_ADDRESS);
      expect(await refuseSend(BOB, "--reply-to", `${anonymous}`)).toContain("no address");
    });
  });

  describe("--discuss and --discussion", () => {
    it("opens a discussion that each side continues", async () => {
      const { discussionId } = await send(ALICE, "--to", BOB_ADDRESS, "--discuss");
      expect(discussionId).toEqual(expect.any(Number));
      for (const [env, target] of [
        [BOB, ALICE_ADDRESS],
        [ALICE, BOB_ADDRESS],
      ] as const) {
        expect(await send(env, "--discussion", `${discussionId}`)).toMatchObject({
          target,
          discussionId,
        });
      }
      expect(await refuseSend(CAROL, "--discussion", `${discussionId}`)).toContain("no side");
    });

    it("needs an address to open, and one of the options that name a session", async () => {
      expect(await refuseSend(TERMINAL, "--to", BOB_ADDRESS, "--discuss")).toContain("address");
      const { id } = await send(ALICE, "--to", BOB_ADDRESS);
      expect(await refuseSend(BOB, "--reply-to", `${id}`, "--discuss")).toContain("--discuss");
    });
  });

  describe("while awareness is off", () => {
    it("still accepts a dispatcher, a reply and a discussion", async () => {
      const { id, discussionId } = await send(ALICE, "--to", BOB_ADDRESS, "--discuss");
      writeSettings(home, {});
      await send(ALICE, "--to", `assistant:${dispatcherId}`);
      await send(BOB, "--reply-to", `${id}`);
      await send(BOB, "--discussion", `${discussionId}`);
    });

    // A non-interactive assistant and its agents check their messages whatever the setting.
    it("still accepts a non-interactive assistant and an agent that it launched", async () => {
      writeSettings(home, {});
      startRun({ assistantId: "aaaaaaaa", ticket: "7" });
      startRun({ kind: "agent", agentId: "bbbbbbbb", owner: ALICE_ADDRESS });
      expect(await send(CAROL, "--ticket", "7")).toMatchObject({ target: ALICE_ADDRESS });
      expect(await send(CAROL, "--to", BOB_ADDRESS)).toMatchObject({ target: BOB_ADDRESS });
    });

    it.each([
      ["an interactive session", () => CAROL_ADDRESS],
      ["a dispatcher", () => `assistant:${dispatcherId}`],
    ])("refuses an agent that %s launched", async (_name, owner) => {
      writeSettings(home, {});
      startRun({ kind: "agent", agentId: "bbbbbbbb", owner: owner() });
      expect(await refuseSend(ALICE, "--to", BOB_ADDRESS)).toContain("awareness");
    });

    it("refuses an interactive session, and an agent that does not run", async () => {
      writeSettings(home, {});
      expect(await refuseSend(ALICE, "--to", CAROL_ADDRESS)).toContain("awareness");
      expect(await refuseSend(ALICE, "--to", BOB_ADDRESS)).toContain("awareness");
    });
  });
});

describe("message check", () => {
  it("prints each message once, with its source and its text", async () => {
    await run(ALICE, "send", "--to", BOB_ADDRESS, "-m", "First text\nSecond line");
    await run(CAROL, "send", "--to", BOB_ADDRESS, "-m", "Other text");
    const { code, stdout } = await run(BOB, "check");
    expect(code).toBe(0);
    const order = [ALICE_ADDRESS, "First text\nSecond line", CAROL_ADDRESS, "Other text"];
    const positions = order.map((data) => stdout.indexOf(data));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(await run(BOB, "check")).toMatchObject({ code: 0, stdout: "" });
    expect((await listAll()).map(({ state }: { state: string }) => state)).toEqual([
      "read",
      "read",
    ]);
  });

  // The reader runs the command of the header: a closed discussion refuses `--discussion`.
  it("names a command that answers whatever becomes of the discussion", async () => {
    const { id, discussionId } = await send(ALICE, "--to", BOB_ADDRESS, "--discuss");
    await send(ALICE, "--to", CAROL_ADDRESS, "--discuss");
    const open = await run(BOB, "check");
    expect(open.stdout).toContain(`message send --reply-to ${id}`);
    expect(open.stdout).not.toContain("--discussion");
    expect(open.stdout).toContain(`watch add discussion ${discussionId}`);
    now += 31 * MINUTE;
    const closed = await run(CAROL, "check");
    expect(closed.stdout).toContain(`message send --reply-to ${id + 1}`);
    expect(closed.stdout).not.toContain("--discussion");
  });

  it("is refused to a dispatcher session and to a caller without an address", async () => {
    await send(ALICE, "--dispatcher", ".");
    for (const env of [dispatcherEnv(), TERMINAL]) {
      expect(await run(env, "check")).toMatchObject({ code: 1, stdout: "" });
    }
    expect((await listAll())[0].state).toBe("unread");
  });

  describe("while its output is not done", () => {
    /** Runs a check whose output calls `during`, then ends with `failure`. */
    function checkInto(during: () => Promise<void>, failure?: Error): Promise<number> {
      const stdout = new Writable({
        write: (_chunk, _encoding, done) => {
          during().then(() => done(failure), done);
        },
      }).on("error", () => {});
      return main({
        argv: ["node", "alignfirst", "message", "check"],
        cwd: project,
        env: BOB,
        home,
        stdin: Readable.from([]),
        stdout,
        stderr: { write: () => {} },
      });
    }

    it("refuses a cancellation, prints the message in no other check, and takes an answer", async () => {
      const { discussionId } = await send(ALICE, "--to", BOB_ADDRESS, "--discuss");
      const code = await checkInto(async () => {
        expect((await run(ALICE, "cancel", "1")).code).toBe(1);
        expect(await run(BOB, "check")).toMatchObject({ code: 0, stdout: "" });
        await send(BOB, "--discussion", `${discussionId}`);
      });
      expect(code).toBe(0);
      expect((await listAll())[0]).toMatchObject({ state: "answered", cancelledAt: null });
    });

    it("gives the messages to the next check when the output fails", async () => {
      await send(ALICE, "--to", BOB_ADDRESS);
      expect(await checkInto(async () => {}, new Error("closed"))).toBe(1);
      expect((await listAll())[0].state).toBe("unread");
      expect((await run(BOB, "check")).stdout).toContain("Hello");
    });
  });

  it("prints no message when the store cannot be written", async () => {
    await send(ALICE, "--to", BOB_ADDRESS);
    const directory = join(home, ".alignfirst");
    chmodSync(storePath(alignfirstHomeOf(home)), 0o444);
    chmodSync(directory, 0o555);
    const { code, stdout, stderr } = await run(BOB, "check").finally(() => {
      chmodSync(directory, 0o755);
      chmodSync(storePath(alignfirstHomeOf(home)), 0o644);
    });
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("sandbox");
    expect((await listAll())[0].state).toBe("unread");
  });

  // A session that reads of a sandbox may stop checking for good, and a lock or a release
  // mismatch passes.
  it("names no sandbox when the store fails for another reason than a refused write", async () => {
    await send(ALICE, "--to", BOB_ADDRESS);
    const version = await setSchemaVersion(99);
    const { code, stdout, stderr } = await run(BOB, "check").finally(() =>
      setSchemaVersion(version),
    );
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).not.toContain("sandbox");
    expect((await listAll())[0].state).toBe("unread");
  });

  // SQLite answers alike for a store that it may not create and for a path that holds no file.
  it("names no sandbox when the path of the store holds a directory", async () => {
    const path = storePath(alignfirstHomeOf(home));
    rmSync(path);
    mkdirSync(path);
    const { code, stderr } = await run(BOB, "check");
    expect(code).toBe(1);
    expect(stderr).not.toContain("sandbox");
  });
});

describe("message cancel", () => {
  it("withdraws an unread message, and gives the state of one that is read", async () => {
    const { id } = await send(ALICE, "--to", BOB_ADDRESS);
    expect((await run(ALICE, "cancel", `${id}`)).code).toBe(0);
    expect(await run(BOB, "check")).toMatchObject({ code: 0, stdout: "" });
    expect((await run(ALICE, "cancel", `${id}`)).stderr).toContain("cancelled");

    const { id: readId } = await send(ALICE, "--to", BOB_ADDRESS);
    await run(BOB, "check");
    const refused = await run(ALICE, "cancel", `${readId}`);
    expect(refused).toMatchObject({ code: 1, stderr: expect.stringContaining("read") });
    expect((await listAll()).at(-1).state).toBe("read");
  });

  it("reserves a message to its sender, or to a caller without an address", async () => {
    const { id } = await send(ALICE, "--to", BOB_ADDRESS);
    expect((await run(CAROL, "cancel", `${id}`)).code).toBe(1);
    expect((await listAll())[0].state).toBe("unread");
    expect((await run(TERMINAL, "cancel", `${id}`)).code).toBe(0);
    expect((await listAll())[0].state).toBe("cancelled");
  });
});

describe("message close", () => {
  it.each([
    ["the opener", ALICE, ALICE_ADDRESS],
    ["the peer", BOB, BOB_ADDRESS],
  ])("closes the discussion for both sides, by %s", async (_side, env, address) => {
    const { id, discussionId } = await send(ALICE, "--to", BOB_ADDRESS, "--discuss");
    expect((await run(CAROL, "close", `${discussionId}`)).code).toBe(1);
    expect((await run(env, "close", `${discussionId}`)).code).toBe(0);
    expect(await refuseSend(ALICE, "--discussion", `${discussionId}`)).toContain("--reply-to");
    expect(await send(BOB, "--reply-to", `${id}`)).toMatchObject({ discussionId: null });
    const again = await run(ALICE, "close", `${discussionId}`);
    expect(again).toMatchObject({ code: 1, stderr: expect.stringContaining(address) });
  });
});

describe("message list", () => {
  it("lists the messages that the caller sent or received, and all with --all", async () => {
    const sent = await send(ALICE, "--to", BOB_ADDRESS);
    const received = await send(CAROL, "--to", ALICE_ADDRESS);
    const foreign = await send(CAROL, "--to", BOB_ADDRESS);
    const idsOf = async (env: NodeJS.ProcessEnv, ...args: string[]) => {
      const document = JSON.parse((await run(env, "list", "--json", ...args)).stdout);
      const ids = document.messages.map(({ id }: { id: number }) => id);
      return { address: document.address, ids };
    };
    expect(await idsOf(ALICE)).toEqual({ address: ALICE_ADDRESS, ids: [sent.id, received.id] });
    expect(await idsOf(TERMINAL)).toEqual({ address: null, ids: [] });
    expect((await idsOf(TERMINAL, "--all")).ids).toEqual([sent.id, received.id, foreign.id]);
  });

  it("never gives the text of a message", async () => {
    await run(ALICE, "send", "--to", BOB_ADDRESS, "-m", "Private text");
    for (const args of [["list"], ["list", "--json"]]) {
      const { stdout } = await run(BOB, ...args);
      expect(stdout).toContain(ALICE_ADDRESS);
      expect(stdout).not.toContain("Private text");
    }
  });
});
