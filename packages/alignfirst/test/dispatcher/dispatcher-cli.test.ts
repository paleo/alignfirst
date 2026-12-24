import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  addEvent,
  endSession,
  ensureDispatcher,
  listPendingEvents,
  listRuns,
  openSession,
  recordTurn,
} from "../../src/dispatcher/dispatcher-store.js";
import { openStoreDatabase } from "../../src/store/database.js";
import type { SqliteDatabase } from "../../src/store/sqlite.js";
import { installFakeAgent } from "../code/stand-ins.js";
import { makeTempDir, runMain, writeConfig } from "../helpers.js";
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
  writeConfig(home, { code: { harness: "claude" } });
  ({ path } = installFakeAgent(base, "claude", ""));
  dispatcherId = await useStore((database) => ensureDispatcher(database, project).id);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

async function useStore<T>(action: (database: SqliteDatabase) => T): Promise<T> {
  const database = await openStoreDatabase(home);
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

describe("assistant new in a dispatcher session", () => {
  it("queues the run and starts no assistant", async () => {
    const session = await useStore((database) => openSession(database, dispatcherId, undefined));
    const result = await run(
      ["assistant", "new", "--ticket", "7", "-m", "Do it.\nThen stop.", "--profile", "test"],
      dispatcherEnv(),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(await storedRuns()).toMatchObject([
      {
        dispatcherSessionId: session,
        ticket: "7",
        prompt: "Do it.\nThen stop.",
        profile: "test",
        phase: "queued",
        resumed: false,
      },
    ]);
    expect(existsSync(join(base, "bin", "claude-args.txt"))).toBe(false);
  });

  it.each([
    ["without a ticket", [], "--ticket is required"],
    ["with a model, which the queue would lose", ["--ticket", "7", "--model", "x"], "--profile"],
  ])("refuses a run %s", async (_name, args, reason) => {
    await useStore((database) => openSession(database, dispatcherId, undefined));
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
    mkdirSync(join(other, ".plans"));
    const args = ["assistant", "new", "--ticket", "7", "-m", "go"];
    const result = await run(args, dispatcherEnv(), other);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(project);
    expect(await storedRuns()).toEqual([]);
  });
});

describe("dispatcher", () => {
  it("shows a sent message as pending until a turn receives it", async () => {
    const sent = await run(["dispatcher", "send", "-m", "Skip ticket 7."]);
    expect(sent.code, sent.stderr).toBe(0);
    expect(await readStatus()).toMatchObject({
      id: dispatcherId,
      startPath: project,
      supervisorPid: null,
      pendingEvents: [{ kind: "message", body: "Skip ticket 7." }],
      messages: [],
    });
  });

  // A fresh session reads its request there, and nowhere else.
  it("shows the messages that the loop received, without those of an earlier loop", async () => {
    await useStore((database) => {
      const turn = (session: number, message: string) => {
        addEvent(database, dispatcherId, "message", message);
        const eventIds = listPendingEvents(database, dispatcherId).map(({ id }) => id);
        recordTurn(database, session, { sessionId: "s", contextTokens: undefined, eventIds });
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
