import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SESSION_DIR_NAMES } from "../../src/plans/session-dirs.js";
import { listWatches } from "../../src/watch/watch-store.js";
import { alignfirstHomeOf, makeTempDir, runMain, writeConfig, writeSettings } from "../helpers.js";
import { type FakeAgent, installFakeAgent, installFakePi, quote } from "../code/stand-ins.js";
import { installFakeCli } from "./fake-cli.js";

let base: string;
let home: string;
let project: string;
let stateFile: string;
let responseFile: string;
let runsFile: string;
let claude: FakeAgent;

beforeEach(() => {
  base = makeTempDir("alignfirst-judge-");
  home = join(base, "home");
  project = join(base, "project");
  mkdirSync(join(project, ".plans"), { recursive: true });
  stateFile = join(base, "state.txt");
  responseFile = join(base, "response.json");
  runsFile = join(base, "runs.txt");
  writeConfig(home, { code: { harness: "claude" } });
  // Counts its runs, then prints the final response in Claude's stream format.
  claude = installFakeAgent(
    base,
    "claude",
    `printf 'run\\n' >> ${quote(runsFile)}\ncat ${quote(responseFile)}`,
  );
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function run(args: string[], path = claude.path, env: NodeJS.ProcessEnv = {}) {
  return runMain(["watch", ...args], {
    cwd: project,
    home,
    env: { PATH: path, HOME: home, ...env },
  });
}

function respond(text: string): void {
  writeFileSync(responseFile, JSON.stringify({ type: "result", result: text, session_id: "j1" }));
}

async function addJudgedWatch(path?: string, options: string[] = []): Promise<void> {
  const result = await addJudged(options, path);
  expect(result.code, result.stderr).toBe(0);
}

function addJudged(options: string[], path?: string) {
  writeFileSync(stateFile, "build: running\n");
  const add = ["add", "command", "--run", `cat ${quote(stateFile)}`, "--owner", "o"];
  return run([...add, "--judge", "the build finished", ...options], path);
}

// The fallback profile `test`, and `small`, a second Claude profile with a list of models.
function writeJudgeSettings(watch?: object): void {
  const small = { harness: "claude", models: ["opus", "sonnet", "haiku"] };
  const profiles = { test: { harness: "claude" }, small };
  writeSettings(home, { code: { fallbackProfile: "test", profiles }, ...(watch && { watch }) });
}

async function judgedModel(): Promise<string> {
  writeFileSync(stateFile, "build: passed\n");
  respond("VERDICT: yes\nSUMMARY: the build passed");
  expect(await next()).toHaveLength(1);
  const { args } = claude.received();
  return args[args.indexOf("--model") + 1];
}

async function next(path?: string): Promise<{ type: string; summary: string }[]> {
  const result = await run(["next", "--owner", "o", "--json", "--timeout", "1s"], path);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function judgeRuns(): number {
  return existsSync(runsFile) ? readFileSync(runsFile, "utf8").split("\n").length - 1 : 0;
}

describe("the judge of a command watch", () => {
  it("turns a positive verdict into one event with the judge's summary", async () => {
    await addJudgedWatch();
    writeFileSync(stateFile, "build: passed\n");
    respond("VERDICT: yes\nSUMMARY: the build passed");
    const events = await next();
    expect(events).toEqual([
      expect.objectContaining({ type: "changed", summary: "the build passed" }),
    ]);
  });

  it("drops a negative verdict and judges the same output only once", async () => {
    await addJudgedWatch();
    writeFileSync(stateFile, "build: still running\n");
    respond("VERDICT: no\nSUMMARY: the build still runs");
    expect(await next()).toEqual([]);
    expect(await next()).toEqual([]);
    expect(judgeRuns()).toBe(1);
  });

  it("counts a malformed response as a failed poll and judges the change again", async () => {
    await addJudgedWatch();
    writeFileSync(stateFile, "build: passed\n");
    respond("Yes, the build finished.");
    expect(await next()).toEqual([]);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].failures).toBe(1);
    respond("VERDICT: yes\nSUMMARY: the build passed");
    expect(await next()).toEqual([expect.objectContaining({ summary: "the build passed" })]);
  });

  it("starts no agent while the output is unchanged", async () => {
    await addJudgedWatch();
    expect(await next()).toEqual([]);
    expect(judgeRuns()).toBe(0);
  });

  it("leaves no session file", async () => {
    await addJudgedWatch();
    writeFileSync(stateFile, "build: passed\n");
    respond("VERDICT: yes\nSUMMARY: the build passed");
    expect(await next()).toHaveLength(1);
    const entries = readdirSync(base, { recursive: true, encoding: "utf8" });
    const sessionDirs: readonly string[] = SESSION_DIR_NAMES;
    expect(entries.filter((entry) => sessionDirs.includes(basename(entry)))).toEqual([]);
  });

  it("runs the last accepted model of the profile, over its default model", async () => {
    writeConfig(home, {
      code: { harness: "claude", models: ["opus", "sonnet"], defaultModel: "opus" },
    });
    await addJudgedWatch();
    writeFileSync(stateFile, "build: passed\n");
    respond("VERDICT: yes\nSUMMARY: the build passed");
    await next();
    const { args } = claude.received();
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("runs Claude without tools, hooks or skipped permissions, even when the profile skips them", async () => {
    writeConfig(home, { code: { harness: "claude", skipPermissions: true } });
    await addJudgedWatch();
    writeFileSync(stateFile, "build: passed\n");
    respond("VERDICT: yes\nSUMMARY: the build passed");
    await next();
    const { args } = claude.received();
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toEqual({ disableAllHooks: true });
    expect(args).not.toContain("--dangerously-skip-permissions");
  });

  it("stops a judge still running at the deadline", async () => {
    const pidFile = join(base, "judge.pid");
    const slow = installFakeAgent(base, "claude", `echo $$ > ${quote(pidFile)}\nsleep 30`);
    await addJudgedWatch(slow.path);
    writeFileSync(stateFile, "build: passed\n");
    const startedAt = Date.now();
    expect(await next(slow.path)).toEqual([]);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].failures).toBe(0);
  });

  it("passes no model when the profile declares none and has no default", async () => {
    writeConfig(home, { code: { harness: "pi" } });
    const pi = installFakePi(base, "pi-judge", [
      [
        {
          type: "message_end",
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "VERDICT: yes\nSUMMARY: the build passed" }],
            usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
          },
        },
        { type: "agent_settled", aborted: false },
      ],
    ]);
    await addJudgedWatch(pi.path);
    writeFileSync(stateFile, "build: passed\n");
    expect(await next(pi.path)).toHaveLength(1);
    const { args } = pi.received();
    expect(args).not.toContain("--model");
    expect(args).toContain("--no-tools");
  });

  it.each(["codex", "agy", "grok"])("accepts a %s judge", async (harness) => {
    writeConfig(home, { code: { harness } });
    const result = await addJudged([]);
    expect(result.code, result.stderr).toBe(0);
    expect(listWatches(alignfirstHomeOf(home), "o")).toHaveLength(1);
  });

  it("judges with the watch's own profile and model, over the watch.judge setting", async () => {
    writeJudgeSettings({ judge: { profile: "small", model: "opus" } });
    await addJudgedWatch(undefined, ["--judge-profile", "small", "--judge-model", "sonnet"]);
    expect(await judgedModel()).toBe("sonnet");
  });

  it("reads the watch.judge setting at the poll, for a watch added without a choice", async () => {
    writeJudgeSettings();
    await addJudgedWatch();
    writeJudgeSettings({ judge: { profile: "small", model: "opus" } });
    expect(await judgedModel()).toBe("opus");
  });

  it("fails the judgment when the settings file turns invalid during watch next", async () => {
    writeJudgeSettings({ judge: { profile: "small", model: "opus" } });
    const settings = join(home, ".alignfirst", "settings.json");
    const flag = join(base, "corrupt");
    // Once the flag exists, the poll that reads the new output first breaks the settings file.
    const corrupt = `if [ -e ${quote(flag)} ]; then printf '{' > ${quote(settings)}; fi`;
    writeFileSync(stateFile, "build: running\n");
    const add = ["add", "command", "--run", `${corrupt}; cat ${quote(stateFile)}`, "--owner", "o"];
    expect((await run([...add, "--judge", "the build finished"])).code).toBe(0);
    writeFileSync(flag, "");
    writeFileSync(stateFile, "build: passed\n");
    respond("VERDICT: yes\nSUMMARY: the build passed");
    // In a Claude Code session, the automatic resolution would run the built-in Claude profile.
    const next = ["next", "--owner", "o", "--json", "--timeout", "1s"];
    const result = await run(next, claude.path, { CLAUDECODE: "1" });
    expect(JSON.parse(result.stdout)).toEqual([]);
    expect(judgeRuns()).toBe(0);
    expect(listWatches(alignfirstHomeOf(home), "o")[0].failures).toBe(1);
  });

  it("adds no judged watch with a model that the chosen profile does not accept", async () => {
    writeJudgeSettings();
    const result = await addJudged(["--judge-profile", "small", "--judge-model", "luna"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--judge-model");
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
  });

  it("adds no judged watch while the watch.judge setting is invalid", async () => {
    writeJudgeSettings({ judge: { model: "opus" } });
    const result = await addJudged([]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("watch.judge");
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
  });

  it("adds no judged watch when no coding profile resolves", async () => {
    rmSync(join(home, ".alignfirst", "settings.json"));
    writeFileSync(stateFile, "build: running\n");
    const add = ["add", "command", "--run", `cat ${quote(stateFile)}`, "--owner", "o"];
    expect((await run([...add, "--judge", "the build finished"])).code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
    expect((await run(add)).code).toBe(0);
  });

  it("rejects --judge on a platform source", async () => {
    const gh = installFakeCli(base, "gh", {
      "issue view 12 --json state,stateReason,title,body,labels,assignees,comments": {
        state: "OPEN",
        stateReason: "",
        title: "Crash",
        body: "Steps",
        labels: [],
        assignees: [],
        comments: [],
      },
    });
    const add = ["add", "github", "issue", "12", "--owner", "o"];
    expect((await run([...add, "--judge", "closed"], gh.path)).code).toBe(1);
    expect(listWatches(alignfirstHomeOf(home), "o")).toEqual([]);
    expect((await run(add, gh.path)).code).toBe(0);
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
