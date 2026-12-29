import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../../src/cli.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import * as watchStore from "../../src/watch/watch-store.js";
import { listWatches, ownerDirectory, prepareOwnerLock } from "../../src/watch/watch-store.js";
import { alignfirstHomeOf, makeTempDir, runMain, writeSettings } from "../helpers.js";
import { installFakeCli } from "./fake-cli.js";

const PENDING = { watch: "command", type: "changed", summary: "+ y", at: "2026-12-01T10:00:00Z" };
const GH_ISSUE = "issue view 12 --json state,stateReason,title,body,labels,assignees,comments";
const ISSUE = {
  state: "OPEN",
  stateReason: "",
  title: "Crash",
  body: "Steps",
  labels: [],
  assignees: [],
  comments: [],
};

let base: string;
let home: string;

beforeEach(() => {
  base = makeTempDir("alignfirst-watch-");
  home = join(base, "home");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function run(args: string[], env: NodeJS.ProcessEnv = { PATH: process.env.PATH }) {
  return runMain(["watch", ...args], { cwd: base, home, env });
}

describe("watch add", () => {
  it.each([
    ["the CLI is missing", false],
    ["the CLI exits nonzero", true],
  ])("stores nothing when %s", async (_name, installed) => {
    // The fake has no response: it exits 1.
    const fake = installFakeCli(base, "gh", {});
    const path = installed ? fake.path : join(base, "empty");
    const result = await run(["add", "github", "issue", "12", "--owner", "o"], { PATH: path });
    expect(result.code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
  });

  it("keeps an existing watch of the same name", async () => {
    const fake = installFakeCli(base, "gh", { [GH_ISSUE]: ISSUE });
    const env = { PATH: fake.path };
    await run(["add", "github", "issue", "12", "--owner", "o"], env);
    const [before] = listWatches(alignfirstHomeOf(home), "o");
    expect((await run(["add", "github", "issue", "12", "--owner", "o"], env)).code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([before]);
  });

  it("rejects a filter that sets what the watch adds", async () => {
    const fake = installFakeCli(base, "gh", {
      "issue list --limit 5 --json number,title --limit 101": [],
    });
    const result = await run(["add", "github", "issues", "--owner", "o", "--", "--limit", "5"], {
      PATH: fake.path,
    });
    expect(result.code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
  });

  it("requires --owner without a caller identity, and uses the identity otherwise", async () => {
    const add = ["add", "command", "--run", "echo x"];
    expect((await run(add)).code).toBe(1);
    const identified = await run(add, { PATH: process.env.PATH, ALIGNFIRST_ASSISTANT_ID: "a1" });
    expect(identified.code).toBe(0);
    expect(
      listWatches(alignfirstHomeOf(home), "assistant:a1").map((record) => record.name),
    ).toEqual(["command"]);
  });

  it("numbers the unnamed command watches, and refuses a requested name that is taken", async () => {
    const add = ["add", "command", "--owner", "o", "--run"];
    for (const command of ["echo x", "echo y", "echo z"])
      expect((await run([...add, command])).code).toBe(0);
    expect((await run([...add, "echo t", "--name", "command"])).code).toBe(1);
    const names = listWatches(alignfirstHomeOf(home), "o").map((record) => record.name);
    expect(names.sort()).toEqual(["command", "command-2", "command-3"]);
  });

  it("takes the next number when another call takes the name after its selection", async () => {
    const add = ["add", "command", "--owner", "o", "--run"];
    expect((await run([...add, "echo x"])).code).toBe(0);
    // The selections before and after the poll see a free name.
    const taken = vi.spyOn(watchStore, "watchExists");
    taken.mockReturnValueOnce(false).mockReturnValueOnce(false);
    try {
      expect((await run([...add, "echo y"])).code).toBe(0);
    } finally {
      taken.mockRestore();
    }
    const runs = listWatches(alignfirstHomeOf(home), "o").map(({ name, source }) => [name, source]);
    expect(runs).toEqual([
      ["command", { kind: "command", run: "echo x" }],
      ["command-2", { kind: "command", run: "echo y" }],
    ]);
  });

  it("keeps every owner key inside the watches directory", async () => {
    for (const owner of ["..", "a/b"]) {
      expect((await run(["add", "command", "--run", "echo x", "--owner", owner])).code).toBe(0);
    }
    const watches = join(home, ".alignfirst", "watches");
    expect(readdirSync(join(home, ".alignfirst"))).toEqual(["watches"]);
    const owners = readdirSync(watches);
    expect(owners).toHaveLength(2);
    for (const owner of owners) expect(existsSync(join(watches, owner, "command.json"))).toBe(true);
    const listed = JSON.parse((await run(["list", "--all", "--json"])).stdout);
    expect(listed.map((record: { owner: string }) => record.owner).sort()).toEqual(["..", "a/b"]);
  });

  it.each([
    ["1 MiB of standard output in bytes", "process.stdout.write('é'.repeat(600000))"],
    ["1 MiB of standard error", "process.stderr.write('x'.repeat(1100000))"],
  ])("fails a first poll that prints more than %s", async (_name, script) => {
    const command = `${JSON.stringify(process.execPath)} -e "${script}"`;
    const result = await run(["add", "command", "--run", command, "--owner", "o"]);
    expect(result.code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
  });

  it("refuses an owner key whose directory name would exceed a file name", async () => {
    const result = await run(["add", "command", "--run", "echo x", "--owner", "o".repeat(230)]);
    expect(result.code).toBe(1);
    expect(existsSync(join(home, ".alignfirst", "watches"))).toBe(false);
  });

  it("keeps the records private to their owner", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    const directory = ownerDirectory(alignfirstHomeOf(home), "o");
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, "command.json")).mode & 0o777).toBe(0o600);
  });
});

describe("watch remove", () => {
  it("removes the owner's directory with its last watch, while a watch next runs", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    await run(["add", "command", "--run", "echo y", "--name", "other", "--owner", "o"]);
    const lock = acquirePidLock(prepareOwnerLock(alignfirstHomeOf(home), "o"));
    try {
      expect((await run(["remove", "--all", "--owner", "o"])).code).toBe(0);
      expect(existsSync(ownerDirectory(alignfirstHomeOf(home), "o"))).toBe(false);
    } finally {
      if (lock.kind === "acquired") lock.release();
    }
  });
});

describe("watch next", () => {
  // Its supervisor polls: a second poller would hold the turn, and take the events.
  it("is refused in a dispatcher session, for any owner", async () => {
    await run(["add", "command", "--owner", "o", "--run", "echo x"]);
    const env = {
      PATH: process.env.PATH,
      ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4",
      ALIGNFIRST_DISPATCHER: "1",
    };
    const result = await run(["next", "--owner", "o", "--timeout", "1s"], env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("dispatcher session");
  });

  it.each([
    [[], "No event.\n"],
    [["--json"], "[]\n"],
  ])("exits 0 at the timeout of an unchanged source: %j", async (flags, output) => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    const result = await run(["next", "--owner", "o", "--timeout", "1s", ...flags]);
    expect(result).toEqual({ code: 0, stdout: output, stderr: "" });
  });

  it("prints the events left pending by an earlier call, then clears them", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    const pending = {
      watch: "command",
      type: "changed",
      summary: "+ y",
      at: "2026-12-01T10:00:00Z",
    };
    editRecord("o", "command", (record) => ({ ...record, pending: [pending] }));
    const result = await run(["next", "--owner", "o", "--json", "--timeout", "1s"]);
    expect(JSON.parse(result.stdout)).toEqual([pending]);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].pending).toEqual([]);
  });

  it("stops a poll still running at the deadline, with its subprocesses", async () => {
    const flag = join(base, "slow");
    const pidFile = join(base, "pid");
    const slow = `if [ -e ${flag} ]; then sleep 30 & echo $! > ${pidFile}; wait; fi; echo x`;
    await run(["add", "command", "--run", slow, "--owner", "o"]);
    const [before] = listWatches(alignfirstHomeOf(home), "o");
    writeFileSync(flag, "");
    const startedAt = Date.now();
    const result = await run(["next", "--owner", "o", "--timeout", "1s"]);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(result).toEqual({ code: 0, stdout: "No event.\n", stderr: "" });
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([before]);
    expect(await processEnds(Number(readFileSync(pidFile, "utf8")))).toBe(true);
  });

  it.each(["720h", "1200h"])(
    "polls under a deadline of %s, beyond the longest timer",
    async (timeout) => {
      const state = join(base, "state");
      writeFileSync(state, "a\n");
      await run(["add", "command", "--run", `cat ${state}`, "--owner", "o"]);
      writeFileSync(state, "b\n");
      const result = await run(["next", "--owner", "o", "--json", "--timeout", timeout]);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual([expect.objectContaining({ type: "changed" })]);
    },
  );

  it("fails and keeps the pending events when the output closes", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    editRecord("o", "command", (record) => ({ ...record, pending: [PENDING] }));
    const closedPipe = new Writable({
      write: (_chunk, _encoding, done) => done(new Error("write EPIPE")),
    });
    // As `main` does for the process's own streams.
    closedPipe.on("error", () => {});
    const code = await main({
      argv: ["node", "alignfirst", "watch", "next", "--owner", "o", "--timeout", "1s"],
      cwd: base,
      env: { PATH: process.env.PATH },
      home,
      stdin: Readable.from([]),
      stdout: closedPipe,
      stderr: { write: () => {} },
    });
    expect(code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].pending).toEqual([PENDING]);
  });

  it("leaves a watch replaced during its poll as the replacement", async () => {
    const { started } = await addSlowWatch(1);
    const next = run(["next", "--owner", "o", "--timeout", "2s"]);
    await replaceWhenStarted(started);
    await next;
    expect(listWatches(alignfirstHomeOf(home), "o").map((record) => record.source)).toEqual([
      { kind: "command", run: "echo z" },
    ]);
  });

  it("prints nothing of a watch replaced during a poll that the deadline stops", async () => {
    const { started } = await addSlowWatch(30);
    editRecord("o", "command", (record) => ({ ...record, pending: [PENDING] }));
    const next = run(["next", "--owner", "o", "--timeout", "1s"]);
    await replaceWhenStarted(started);
    expect(await next).toEqual({ code: 0, stdout: "No event.\n", stderr: "" });
  });

  it("refuses a second call of the same owner while the first one runs", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    const lock = acquirePidLock(prepareOwnerLock(alignfirstHomeOf(home), "o"));
    try {
      const result = await run(["next", "--owner", "o", "--timeout", "1s"]);
      expect(result).toMatchObject({ code: 1, stdout: "" });
    } finally {
      if (lock.kind === "acquired") lock.release();
    }
  });

  it("reports failing at the fifth consecutive failure, and counts again after a success", async () => {
    const flag = join(base, "fail");
    await run(["add", "command", "--run", `test ! -e ${flag}`, "--owner", "o"]);
    writeFileSync(flag, "");
    editRecord("o", "command", (record) => ({ ...record, failures: 4 }));
    const failing = await run(["next", "--owner", "o", "--json", "--timeout", "1s"]);
    expect(JSON.parse(failing.stdout).map((event: { type: string }) => event.type)).toEqual([
      "failing",
    ]);
    rmSync(flag);
    await run(["next", "--owner", "o", "--timeout", "1s"]);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].failures).toBe(0);
  });

  it("leaves no activity record once it exits", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    await run(["next", "--owner", "o", "--timeout", "1s"]);
    const activity = join(home, ".alignfirst", "activity");
    expect(existsSync(activity) ? readdirSync(activity) : []).toEqual([]);
  });

  it("succeeds when the activity registry cannot be written", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    writeFileSync(join(home, ".alignfirst", "activity"), "not a directory\n");
    const result = await run(["next", "--owner", "o", "--timeout", "1s"]);
    expect(result).toEqual({ code: 0, stdout: "No event.\n", stderr: "" });
  });
});

describe("the watches of the inbox", () => {
  const ALICE = { ALIGNFIRST_ASSISTANT_ID: "aaaaaaaa" };
  const BOB = { ALIGNFIRST_AGENT_ID: "bbbbbbbb" };
  const CAROL = { ALIGNFIRST_AGENT_ID: "cccccccc" };
  const ALICE_ADDRESS = "assistant:aaaaaaaa";
  const BOB_ADDRESS = "agent:bbbbbbbb";

  beforeEach(() => writeSettings(home, { awareness: true }));

  async function message(env: NodeJS.ProcessEnv, ...args: string[]): Promise<void> {
    const result = await runMain(["message", ...args], { cwd: base, home, env });
    expect(result.code, result.stderr).toBe(0);
  }

  // The first discussion of a store has the ID 1, and so has its first message.
  function openDiscussion(): Promise<void> {
    return message(ALICE, "send", "--to", BOB_ADDRESS, "--discuss", "-m", "Hello");
  }

  async function nextEvents(env: NodeJS.ProcessEnv): Promise<string[][]> {
    const result = await run(["next", "--json", "--timeout", "1s"], env);
    expect(result.code, result.stderr).toBe(0);
    return JSON.parse(result.stdout).map(({ watch, type }: watchStore.WatchEvent) => [watch, type]);
  }

  it("creates no message watch when the message is already read", async () => {
    await message(ALICE, "send", "--to", BOB_ADDRESS, "-m", "Hello");
    await message(BOB, "check");
    const read = await run(["add", "message", "1"], ALICE);
    expect(read).toMatchObject({ code: 0, stdout: expect.stringContaining("read") });
    expect(listWatches(alignfirstHomeOf(home), ALICE_ADDRESS)).toEqual([]);
    expect((await run(["add", "message", "1", "--answer"], ALICE)).code).toBe(0);
    expect(listWatches(alignfirstHomeOf(home), ALICE_ADDRESS)).toMatchObject([
      { name: "message-1", source: { kind: "message", id: 1, answer: true }, intervalMs: 10_000 },
    ]);
  });

  it("refuses a discussion watch to an owner that is no side, and to a dispatcher", async () => {
    await openDiscussion();
    const foreign = await run(["add", "discussion", "1"], CAROL);
    expect(foreign).toMatchObject({ code: 1, stderr: expect.stringContaining("no side") });
    const named = await run(["add", "discussion", "1", "--owner", "agent:cccccccc"], BOB);
    expect(named).toMatchObject({ code: 1, stderr: expect.stringContaining("no side") });
    const dispatcher = { ...ALICE, ALIGNFIRST_DISPATCHER: "1" };
    const refused = await run(["add", "discussion", "1"], dispatcher);
    expect(refused).toMatchObject({ code: 1, stderr: expect.stringContaining("dispatcher") });
    expect(watchStore.listOwners(alignfirstHomeOf(home))).toEqual([]);
  });

  it("reports the messages of the other side, then the closure, and removes itself", async () => {
    await openDiscussion();
    await run(["add", "discussion", "1"], BOB);
    expect(await nextEvents(BOB)).toEqual([["discussion-1", "message"]]);
    await message(ALICE, "close", "1");
    expect(await nextEvents(BOB)).toEqual([["discussion-1", "closed"]]);
    expect(listWatches(alignfirstHomeOf(home), BOB_ADDRESS)).toEqual([]);
  });

  it("delivers the event of an ended watch without polling it again", async () => {
    await openDiscussion();
    await run(["add", "discussion", "1"], BOB);
    await message(ALICE, "close", "1");
    // As a call leaves it when it dies before its output.
    const closed = { ...PENDING, watch: "discussion-1", type: "closed" };
    editRecord(BOB_ADDRESS, "discussion-1", (record) => ({
      ...record,
      ended: true,
      pending: [closed],
    }));
    expect(await nextEvents(BOB)).toEqual([["discussion-1", "closed"]]);
    expect(listWatches(alignfirstHomeOf(home), BOB_ADDRESS)).toEqual([]);
  });

  it("removes the caller's watch of the discussion that it closes, and no other", async () => {
    await openDiscussion();
    await message(ALICE, "send", "--to", "agent:cccccccc", "--discuss", "-m", "Hello");
    await run(["add", "discussion", "1", "--name", "bob"], ALICE);
    await run(["add", "discussion", "2"], ALICE);
    await run(["add", "discussion", "1"], BOB);
    await message(ALICE, "close", "1");
    expect(listWatches(alignfirstHomeOf(home), ALICE_ADDRESS).map(({ name }) => name)).toEqual([
      "discussion-2",
    ]);
    expect(listWatches(alignfirstHomeOf(home), BOB_ADDRESS).map(({ name }) => name)).toEqual([
      "discussion-1",
    ]);
  });
});

describe("watch --guide", () => {
  it.each([
    ["claude", { CLAUDECODE: "1" }],
    ["codex", { CODEX_THREAD_ID: "thread" }],
    ["pi", { PI_CODING_AGENT: "true" }],
    ["agy", { ANTIGRAVITY_AGENT: "1" }],
    ["grok", { GROK_AGENT: "1" }],
    ["openclaw", { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" }],
  ])("renders for %s without a placeholder, under 6,000 characters", async (_name, env) => {
    const result = await run(["--guide"], env);
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("{{");
    expect(result.stdout.length).toBeLessThan(6_000);
  });
});

// A watch named `command` whose polls, once `watch add` has taken its baseline, touch the returned
// file, then sleep.
async function addSlowWatch(seconds: number): Promise<{ started: string }> {
  const flag = join(base, "slow");
  const started = join(base, "started");
  const slow = `if [ -e ${flag} ]; then touch ${started}; sleep ${seconds}; fi; echo x`;
  await run(["add", "command", "--run", slow, "--owner", "o"]);
  writeFileSync(flag, "");
  return { started };
}

async function replaceWhenStarted(started: string): Promise<void> {
  while (!existsSync(started)) await delay(20);
  await run(["remove", "command", "--owner", "o"]);
  await run(["add", "command", "--run", "echo z", "--owner", "o"]);
}

async function processEnds(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50; ++attempt) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await delay(20);
  }
  return false;
}

function editRecord(
  owner: string,
  name: string,
  edit: (record: Record<string, unknown>) => Record<string, unknown>,
): void {
  const path = join(ownerDirectory(alignfirstHomeOf(home), owner), `${name}.json`);
  writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, "utf8")))));
}
