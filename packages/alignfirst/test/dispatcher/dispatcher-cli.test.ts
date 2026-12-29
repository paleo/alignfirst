import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  addEvent,
  endRun,
  endSession,
  ensureDispatcher,
  findDispatcher,
  listPendingEvents,
  listRuns,
  openSession,
  queueRun,
  readRun,
  recordTurn,
  startRun,
} from "../../src/dispatcher/dispatcher-store.js";
import { appendToLog, sessionLogPath } from "../../src/dispatcher/session-log.js";
import { insertMessage } from "../../src/message/message-store.js";
import { isProcessGone } from "../../src/process-probe.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { installFakeAgent } from "../code/stand-ins.js";
import { alignfirstHomeOf, makeTempDir, runMain, writeConfig } from "../helpers.js";
import { makeRepository, useProjectFixtures } from "../project/fixtures.js";

const TICKET_ASSISTANT = { ALIGNFIRST_ASSISTANT_ID: "0f0f0f0f" };
const OPENCLAW = { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" };

let base: string;
let home: string;
let project: string;
let path: string;
let dispatcherId: string;

useProjectFixtures();

beforeEach(async () => {
  base = makeTempDir("alignfirst-dispatcher-");
  home = join(base, "home");
  project = makeRepository(base, "project");
  mkdirSync(join(project, ".plans"));
  writeConfig(home, { code: { harness: "claude", models: ["fast"] } });
  ({ path } = installFakeAgent(base, "claude", ""));
  dispatcherId = await useStore((database) => ensureDispatcher(database, project).id);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

async function useStore<T>(action: (database: SqliteDatabase) => T): Promise<T> {
  const database = await openStoreDatabase(alignfirstHomeOf(home));
  try {
    return action(database);
  } finally {
    database.close();
  }
}

function run(args: string[], env: NodeJS.ProcessEnv = {}, cwd = project) {
  return runMain(args, { cwd, home, env: { PATH: path, ...env } });
}

function dispatcherEnv(): NodeJS.ProcessEnv {
  return { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: dispatcherId, ALIGNFIRST_DISPATCHER: "1" };
}

function storedRuns() {
  return useStore((database) => listRuns(database, dispatcherId));
}

async function readStatus() {
  const result = await run(["dispatcher", "status", "--json"]);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

/** Stores a message for the assistant `1a2b3c4d`, as a dispatcher does for a comment. */
function sendComment(database: SqliteDatabase, sentAt: Date, expiresAt: Date): void {
  insertMessage(
    database,
    {
      target: "assistant:1a2b3c4d",
      source: { kind: "none", address: undefined, project: undefined, ticket: undefined },
      body: "A comment.",
      expiresAt,
      link: undefined,
    },
    sentAt,
  );
}

describe("assistant new in a dispatcher session", () => {
  it("queues the run and starts no assistant", async () => {
    const session = await useStore((database) => openSession(database, dispatcherId, undefined));
    const result = await run(
      ["assistant", "new", "--ticket", "7", "-m", "Do it.\nThen stop."],
      dispatcherEnv(),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(await storedRuns()).toMatchObject([
      {
        dispatcherSessionId: session,
        ticket: "7",
        prompt: "Do it.\nThen stop.",
        phase: "queued",
        resumed: false,
      },
    ]);
    expect(existsSync(join(base, "bin", "claude-args.txt"))).toBe(false);
  });

  it("keeps the run options of a new run, and none for a resume without them", async () => {
    await useStore((database) => openSession(database, dispatcherId, undefined));
    const sessions = join(project, ".plans", "8", "_sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "20261201-100000.assistant.md"),
      "---\nstatus: succeeded\nrole: assistant\nagent: claude\nprofile: test\nmodel: fast\n" +
        "ticket: 8\nsessionId: s-8\nassistantId: 0f0f0f0f\n---\n",
    );
    const options = { profile: "test", model: "fast", effort: "high", meta: "key" };
    const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
    for (const args of [
      ["new", "--ticket", "7", "-m", "go", ...flags],
      ["resume", "s-8", "-m", "more"],
    ]) {
      const result = await run(["assistant", ...args], dispatcherEnv());
      expect(result.code, result.stderr).toBe(0);
    }
    expect((await readStatus()).queuedRuns).toMatchObject([
      { ticket: "7", resumed: false, ...options },
      { ticket: "8", resumed: true, profile: null, model: null, effort: null, meta: null },
    ]);
    // A usage limit holds the resume too: it runs on the profile that its session recorded.
    expect(await storedRuns()).toMatchObject([
      { resolvedProfile: "test" },
      { resolvedProfile: "test" },
    ]);
  });

  // The built-in profile of the harness accepts `opus`; the profile of the session does not.
  it.each([
    ["without a ticket", [], "--ticket is required"],
    ["with a model that its profile does not accept", ["--ticket", "7", "--model", "opus"], "fast"],
  ])("refuses a run %s", async (_name, args, reason) => {
    await useStore((database) => openSession(database, dispatcherId, "test"));
    const result = await run(["assistant", "new", "-m", "go", ...args], dispatcherEnv());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(reason);
    expect(await storedRuns()).toEqual([]);
  });

  it("refuses a run without an open session", async () => {
    await useStore((database) =>
      endSession(database, openSession(database, dispatcherId, undefined), "stopped"),
    );
    const result = await run(["assistant", "new", "--ticket", "7", "-m", "go"], dispatcherEnv());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("no open session");
    expect(await storedRuns()).toEqual([]);
  });

  // The supervisor starts every assistant from its start place.
  it("refuses a run from another project", async () => {
    await useStore((database) => openSession(database, dispatcherId, undefined));
    const other = makeRepository(base, "other");
    const args = ["assistant", "new", "--ticket", "7", "-m", "go"];
    const result = await run(args, dispatcherEnv(), other);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(project);
    expect(await storedRuns()).toEqual([]);
  });
});

describe("dispatcher", () => {
  it("shows a sent message as unread, without its text, until a turn takes it", async () => {
    const sent = await run(["dispatcher", "send", "-m", "Skip ticket 7."]);
    expect(sent.code, sent.stderr).toBe(0);
    const status = await readStatus();
    expect(status).toMatchObject({
      id: dispatcherId,
      startPath: project,
      alignfirstHome: join(home, ".alignfirst"),
      supervisorPid: null,
      pendingEvents: [],
      unreadMessages: [{ source: { kind: "none", address: null, project } }],
      messages: [],
    });
    const text = await run(["dispatcher", "status"]);
    expect(`${JSON.stringify(status)}${text.stdout}`).not.toContain("Skip ticket 7.");
  });

  // The dispatcher guide tells the event of an earlier run by this number, and bounds a comment by
  // this time.
  it("gives the last run of each ticket with its number and its queue time", async () => {
    const last = await useStore((database) => {
      const dispatcherSessionId = openSession(database, dispatcherId, undefined);
      queueRun(database, { dispatcherSessionId, ticket: "7", prompt: "go" });
      const id = queueRun(database, { dispatcherSessionId, ticket: "7", prompt: "go on" });
      database.run(
        "UPDATE dispatcher_run SET requested_at = '2026-12-01 10:00:00' WHERE id = ?",
        id,
      );
      return id;
    });
    const queuedAt = "2026-12-01T10:00:00.000Z";
    expect((await readStatus()).tickets).toMatchObject([
      { id: last, ticket: "7", requestedAt: queuedAt },
    ]);
    const text = await run(["dispatcher", "status"]);
    expect(text.stdout).toContain(`7: run ${last} (queued ${queuedAt})`);
  });

  // The dispatcher resumes an assistant for a message that reached it after its last check.
  it("counts the messages that the assistant of an ended run left unread", async () => {
    const now = new Date();
    await useStore((database) => {
      const dispatcherSessionId = openSession(database, dispatcherId, undefined);
      const ended = queueRun(database, { dispatcherSessionId, ticket: "7", prompt: "go" });
      endRun(database, dispatcherId, ended, {
        outcome: "done",
        assistantSessionId: "s-7",
        assistantId: "1a2b3c4d",
        event: "Assistant run on ticket 7 ended.",
      });
      queueRun(database, { dispatcherSessionId, ticket: "8", prompt: "go" });
      for (const expiresAt of [
        new Date(now.getTime() + 60_000),
        new Date(now.getTime() - 60_000),
      ]) {
        sendComment(database, now, expiresAt);
      }
    });
    expect((await readStatus()).tickets).toMatchObject([
      { ticket: "7", assistantId: "1a2b3c4d", unreadMessages: 1 },
      { ticket: "8", assistantId: null, unreadMessages: null },
    ]);
    const lines = (await run(["dispatcher", "status"])).stdout.split("\n");
    expect(lines.find((line) => line.startsWith("  7: "))).toMatch(/\b1 unread message$/);
    expect(lines.find((line) => line.startsWith("  8: "))).not.toContain("unread");
  });

  // A resume would leave unread again what a whole run left unread: the guide reads these words.
  // A message of the second of the start may follow it, so it counts as new.
  it("tells apart the unread messages that already waited when the run started", async () => {
    await useStore((database) => {
      const dispatcherSessionId = openSession(database, dispatcherId, undefined);
      const ended = queueRun(database, { dispatcherSessionId, ticket: "7", prompt: "go" });
      startRun(database, ended);
      endRun(database, dispatcherId, ended, {
        outcome: "done",
        assistantSessionId: "s-7",
        assistantId: "1a2b3c4d",
        event: "Assistant run on ticket 7 ended.",
      });
      const start = readRun(database, ended)?.startedAt?.getTime();
      if (start === undefined) throw new Error("the run has no start time");
      for (const sentAt of [start - 60_000, start, start + 60_000]) {
        sendComment(database, new Date(sentAt), new Date(start + 3_600_000));
      }
    });
    expect((await readStatus()).tickets).toMatchObject([
      { ticket: "7", unreadMessages: 3, missedMessages: 1 },
    ]);
    const lines = (await run(["dispatcher", "status"])).stdout.split("\n");
    expect(lines.find((line) => line.startsWith("  7: "))).toMatch(/, 1 from before the run$/);
  });

  // A fresh session reads its request there, and nowhere else.
  it("shows the messages that the loop received, without those of an earlier loop", async () => {
    await useStore((database) => {
      const turn = (session: number, message: string) => {
        addEvent(database, dispatcherId, "message", message);
        const eventIds = listPendingEvents(database, dispatcherId).map(({ id }) => id);
        const endedAt = new Date();
        recordTurn(database, session, {
          sessionId: "s",
          contextTokens: undefined,
          eventIds,
          endedAt,
        });
      };
      const earlier = openSession(database, dispatcherId, undefined);
      turn(earlier, "Earlier request");
      endSession(database, earlier, "done");
      const first = openSession(database, dispatcherId, undefined);
      turn(first, "Request");
      addEvent(database, dispatcherId, "watch", "[issue-7] comment");
      turn(first, "Follow-up");
      endSession(database, first, "context");
      turn(openSession(database, dispatcherId, undefined), "Last word");
      addEvent(database, dispatcherId, "message", "Pending");
    });
    const { messages } = await readStatus();
    expect(messages.map(({ body }: { body: string }) => body)).toEqual([
      "Request",
      "Follow-up",
      "Last word",
    ]);
  });

  // A dispatcher reads there what happened to an earlier session of its loop.
  it("gives a dispatcher session the latest lines of its log, and those of an earlier one", async () => {
    const log = (session: number, lines: string[]) =>
      appendToLog(
        sessionLogPath(alignfirstHomeOf(home), { id: session, dispatcherId }),
        `${lines.join("\n")}\n`,
      );
    const [earlier, current] = await useStore((database) => {
      const first = openSession(database, dispatcherId, undefined);
      endSession(database, first, "stopped");
      return [first, openSession(database, dispatcherId, undefined)];
    });
    log(earlier, ["earlier-1"]);
    log(current, ["current-1", "current-2", "current-3"]);
    const latest = await run(["dispatcher", "logs", "--lines", "2"], dispatcherEnv());
    expect(latest.stdout).toMatch(/\n\ncurrent-2\ncurrent-3\n$/);
    const other = await run(["dispatcher", "logs", "--session", `${earlier}`], dispatcherEnv());
    expect(other.stdout).toMatch(/\n\nearlier-1\n$/);
  });

  it("refuses the log of a session of another dispatcher", async () => {
    const other = makeRepository(base, "other");
    const session = await useStore((database) =>
      openSession(database, ensureDispatcher(database, other).id, undefined),
    );
    const result = await run(["dispatcher", "logs", "--session", `${session}`]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`no session ${session}`);
  });

  it("reads the dispatcher of its session, wherever a dispatcher session runs", async () => {
    const other = makeRepository(base, "other");
    await useStore((database) => ensureDispatcher(database, other));
    const result = await run(["dispatcher", "status", "--json"], dispatcherEnv(), other);
    expect(JSON.parse(result.stdout)).toMatchObject({ id: dispatcherId, startPath: project });
  });

  // The retry with a profile would deliver the request twice, and `status` would show a dispatcher.
  it("stores nothing of a run refused at its launch", async () => {
    const other = makeRepository(base, "other");
    mkdirSync(join(other, ".plans"));
    writeFileSync(
      join(other, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, dispatcher: {} }),
    );
    const result = await run(["dispatcher", "run", "-m", "Dispatch ticket 7."], {}, other);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--profile");
    expect(await useStore((database) => findDispatcher(database, other))).toBeUndefined();
  });

  // The supervisor died without releasing its lock, and its pid was given to another process.
  it.each([
    ["was reused", "another start", 0],
    ["has an unknown start time", undefined, 1],
  ])("stop spares a process whose pid %s", async (_name, startTime, code) => {
    const bystander = spawn("sleep", ["60"], { stdio: "ignore" });
    try {
      const lock = join(home, ".alignfirst", "dispatchers", dispatcherId);
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, "pid"), String(bystander.pid));
      writeFileSync(join(lock, "token"), "0b6c3f5e-8a1d-4c2b-9e7f-1a2b3c4d5e6f");
      if (startTime !== undefined) writeFileSync(join(lock, "start-time"), startTime);
      const result = await run(["dispatcher", "stop"]);
      expect(result.code, result.stderr).toBe(code);
      expect(bystander.killed || bystander.signalCode !== null).toBe(false);
      expect(isProcessGone(bystander.pid ?? 0, null)).toBe(false);
    } finally {
      bystander.kill("SIGKILL");
    }
  });

  // They give back control of a running dispatcher while the user repairs the file.
  it.each(["status", "stop"])("serves %s while the settings file is invalid", async (command) => {
    writeFileSync(join(home, ".alignfirst", "settings.json"), "{");
    const result = await run(["dispatcher", command]);
    expect(result.code, result.stderr).toBe(0);
    expect((await run(["dispatcher", "send", "-m", "go"])).code).toBe(1);
  });

  it.each<[string, () => NodeJS.ProcessEnv, { status: number; send: number }]>([
    ["a terminal", () => ({}), { status: 0, send: 0 }],
    ["an OpenClaw session", () => OPENCLAW, { status: 0, send: 0 }],
    ["a dispatcher session", dispatcherEnv, { status: 0, send: 1 }],
    ["an assistant on a ticket", () => TICKET_ASSISTANT, { status: 1, send: 1 }],
    ["a delegated agent", () => ({ ALIGNFIRST_DELEGATED_AGENT: "1" }), { status: 1, send: 1 }],
  ])("serves status and send as the role of %s allows", async (_caller, env, expected) => {
    const status = await run(["dispatcher", "status"], env());
    const send = await run(["dispatcher", "send", "-m", "go"], env());
    expect({ status: status.code, send: send.code }).toEqual(expected);
  });
});
