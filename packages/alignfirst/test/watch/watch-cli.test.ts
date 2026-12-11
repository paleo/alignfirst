import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquirePidLock } from "../../src/pid-lock.js";
import { listWatches, ownerDirectory } from "../../src/watch/watch-store.js";
import { makeTempDir, runMain } from "../helpers.js";
import { installFakeCli } from "./fake-cli.js";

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
    expect(listWatches(home, "o")).toEqual([]);
  });

  it("keeps an existing watch of the same name", async () => {
    const fake = installFakeCli(base, "gh", { [GH_ISSUE]: ISSUE });
    const env = { PATH: fake.path };
    await run(["add", "github", "issue", "12", "--owner", "o"], env);
    const [before] = listWatches(home, "o");
    expect((await run(["add", "github", "issue", "12", "--owner", "o"], env)).code).toBe(1);
    expect(listWatches(home, "o")).toEqual([before]);
  });

  it("rejects a filter that sets what the watch adds", async () => {
    const fake = installFakeCli(base, "gh", {
      "issue list --limit 5 --json number,title --limit 101": [],
    });
    const result = await run(["add", "github", "issues", "--owner", "o", "--", "--limit", "5"], {
      PATH: fake.path,
    });
    expect(result.code).toBe(1);
    expect(listWatches(home, "o")).toEqual([]);
  });

  it("requires --owner without a caller identity, and uses the identity otherwise", async () => {
    const add = ["add", "command", "--run", "echo x"];
    expect((await run(add)).code).toBe(1);
    const identified = await run(add, { PATH: process.env.PATH, ALIGNFIRST_ASSISTANT_ID: "a1" });
    expect(identified.code).toBe(0);
    expect(listWatches(home, "assistant:a1").map((record) => record.name)).toEqual(["command"]);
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
});

describe("watch next", () => {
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
    expect(listWatches(home, "o")[0].pending).toEqual([]);
  });

  it("refuses a second call of the same owner while the first one runs", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    const lock = acquirePidLock(join(ownerDirectory(home, "o"), ".next.lock"));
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
    expect(listWatches(home, "o")[0].failures).toBe(0);
  });

  it("leaves no activity record once it exits", async () => {
    await run(["add", "command", "--run", "echo x", "--owner", "o"]);
    await run(["next", "--owner", "o", "--timeout", "1s"]);
    const activity = join(home, ".alignfirst", "activity");
    expect(existsSync(activity) ? readdirSync(activity) : []).toEqual([]);
  });
});

describe("watch --guide", () => {
  it.each([
    ["claude", { CLAUDECODE: "1" }],
    ["codex", { CODEX_THREAD_ID: "thread" }],
    ["pi", { PI_CODING_AGENT: "true" }],
    ["agy", { ANTIGRAVITY_AGENT: "1" }],
    ["openclaw", { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" }],
  ])("renders for %s without a placeholder, under 6,000 characters", async (_name, env) => {
    const result = await run(["--guide"], env);
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("{{");
    expect(result.stdout.length).toBeLessThan(6_000);
  });
});

function editRecord(
  owner: string,
  name: string,
  edit: (record: Record<string, unknown>) => Record<string, unknown>,
): void {
  const path = join(ownerDirectory(home, owner), `${name}.json`);
  writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, "utf8")))));
}
