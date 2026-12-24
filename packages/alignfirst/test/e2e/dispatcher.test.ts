import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isProcessGone } from "../../src/process-probe.js";
import {
  CLAUDE_LIMIT,
  CLAUDE_LIMIT_RESETS_AT,
  installFakeAgent,
  printJsonLines,
  quote,
  refusedClaudeStream,
} from "../code/stand-ins.js";
import { writeConfig } from "../helpers.js";

const ALIGNFIRST_BIN = fileURLToPath(new URL("../../bin/alignfirst.mjs", import.meta.url));
const TEST_TIMEOUT_MS = 90_000;
const WAIT_MS = 30_000;
// The supervisor looks for a turn to start every second.
const TWO_TICKS_MS = 2_000;
const REQUEST = "Dispatch ticket 7.";
const DONE_REPORT = "Outcome: done\n\nThe pull request is open.";
const FINAL_REPORT = "Outcome: done\n\nTicket 7 is merged.";
const NEWS = "The network is back.";
const OUTAGE = "The service is overloaded.";
const MINUTE_MS = 60_000;
const QUARTER_MS = 15 * MINUTE_MS;

let base: string;
let project: string;
let env: NodeJS.ProcessEnv;
let supervisors: ChildProcess[];
/** The output of the supervisors, for the diagnosis of a failure. */
let log: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "alignfirst-dispatcher-e2e-"));
  project = join(base, "project");
  supervisors = [];
  log = "";
  mkdirSync(join(project, ".plans"), { recursive: true });
  execFileSync("git", ["init", "--quiet", project]);
  writeFileSync(
    join(project, "alignfirst.json"),
    JSON.stringify({ schemaVersion: 1, dispatcher: {} }),
  );
  const home = join(base, "home");
  writeConfig(home, { code: { harness: "claude" } });
  // A fresh environment: no harness marker and no role variable.
  env = { HOME: home, PATH: process.env.PATH, NODE_OPTIONS: installClock() };
});

afterEach(async () => {
  for (const supervisor of supervisors) {
    supervisor.kill("SIGTERM");
    await exitOf(supervisor);
  }
  // Outlives a supervisor that a failed test killed.
  if (existsSync(assistantPidFile()) && isAlive(readAssistantPid())) {
    process.kill(readAssistantPid(), "SIGKILL");
  }
  rmSync(base, { recursive: true, force: true });
});

describe("dispatcher run", () => {
  it(
    "runs the assistants that its dispatcher queues, until the dispatcher is done",
    async () => {
      installFakeClaude({
        dispatcher: queueThenFinish("--meta run-7"),
        assistant: printReport("assistant-1", DONE_REPORT),
      });

      const supervisor = startSupervisor(["--message", REQUEST]);
      expect(await exitOf(supervisor), log).toBe(0);

      expect(log).toContain(FINAL_REPORT);
      const turnFile = /session file: (\S+)\n/.exec(log)?.[1];
      expect(run(["assistant", "status", turnFile ?? ""])).toContain("sessionId: dispatcher-1\n");
      const { id } = readStatus();
      const byKey = run(["assistant", "status", "--meta", "run-7"]);
      expect(byKey).toContain(`owner: assistant:${id}\n`);
      expect(prompt(1)).toContain(REQUEST);
      expect(prompt(2)).toContain("ticket 7");
      const report = /assistant status (\S+) --result/.exec(prompt(2))?.[1];
      expect(run(["assistant", "status", report ?? "", "--result"])).toContain(DONE_REPORT);
      expect(JSON.parse(run(["dispatcher", "stats", "--json"]))).toMatchObject([
        { turns: 2, endReason: "done", entireTickets: ["7"], startedAssistants: ["assistant-1"] },
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "continues after a stop in a fresh session, which gets the interrupted run",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant();
      run(["dispatcher", "stop"]);
      expect(await exitOf(supervisor)).toBe(143);
      expect(isAlive(assistantPid)).toBe(false);
      expect(readStatus()).toMatchObject({
        supervisorPid: null,
        session: { endReason: "stopped" },
        tickets: [
          { ticket: "7", phase: "ended", outcome: "interrupted", sessionId: "assistant-1" },
        ],
        runningRuns: [],
        pendingEvents: [{ kind: "assistant" }],
      });
      await continueLoop();
    },
    TEST_TIMEOUT_MS,
  );

  // The children outlive a supervisor that is killed: a second dispatcher would work beside them.
  it(
    "stops the assistant that outlived a crash, and continues as after a stop",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant();
      supervisor.kill("SIGKILL");
      await exitOf(supervisor);
      expect(isAlive(assistantPid)).toBe(true);
      await continueLoop();
      expect(isAlive(assistantPid)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "opens a fresh session after a turn that compacted its context",
    async () => {
      const usage = (tokens: number) =>
        printJsonLines({
          type: "assistant",
          message: { content: [], usage: { input_tokens: tokens } },
        });
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${usage(1000)}; ${usage(10)}; fi
${queueThenFinish("")}`,
        assistant: printReport("assistant-1", DONE_REPORT),
      });
      expect(await exitOf(startSupervisor(["--message", REQUEST])), log).toBe(0);
      expect(JSON.parse(run(["dispatcher", "stats", "--json"]))).toMatchObject([
        { turns: 1, endReason: "context" },
        { turns: 1, endReason: "done" },
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  // An expired login, for example: the user repairs it, then repeats the command.
  it(
    "delivers once a request repeated after a first turn that failed",
    async () => {
      installFakeClaude({
        dispatcher: `[ "$turn" = 1 ] && exit 1
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: "exit 1",
      });
      expect(await exitOf(startSupervisor(["--message", REQUEST]))).toBe(1);
      expect(await exitOf(startSupervisor(["--message", REQUEST])), log).toBe(0);
      expect(readStatus().messages.map(({ body }) => body)).toEqual([REQUEST]);
      expect(prompt(2)).not.toContain("dispatcher status");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "retries a failed turn after a minute, with its events, while the assistants keep running",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant(
        `if [ "$turn" = 2 ]; then ${printError("dispatcher-1", OUTAGE)}; exit 1; fi
if [ "$turn" = 3 ]; then ${printReport("dispatcher-1", "Noted.")}; exit 0; fi
${queueThenFinish("")}`,
      );
      run(["dispatcher", "send", "--message", NEWS]);
      await waitForRetry(1);
      const { lastTurn, retry } = readStatus();
      expect(lastTurn).toMatchObject({ status: "failed", failure: "exit reason error" });
      expect(retry?.number).toBe(1);
      expect(Date.parse(retry?.dueAt ?? "") - Date.parse(lastTurn?.endedAt ?? "")).toBe(MINUTE_MS);
      await sleep(TWO_TICKS_MS);
      expect(hasStarted(3)).toBe(false);
      expect(isAlive(assistantPid)).toBe(true);
      advanceClock(MINUTE_MS);
      await waitUntil(() => readStatus().session?.turns === 2, "the retry has succeeded");
      expect(readStatus()).toMatchObject({ lastTurn: { status: "succeeded" }, retry: null });
      run(["dispatcher", "send", "--message", "Finish."]);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(prompt(3)).toContain(NEWS);
      // The failed turn may have acted: the retry must check the state of the loop.
      expect(prompt(2)).not.toContain("dispatcher status");
      expect(prompt(3)).toContain("dispatcher status");
      expect(prompt(4)).not.toContain("dispatcher status");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "gives up after three retries, one of them started early by a message",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant(
        `if [ "$turn" -ge 2 ]; then exit 1; fi
${queueThenFinish("")}`,
      );
      run(["dispatcher", "send", "--message", "Hurry."]);
      await waitForRetry(1);
      advanceClock(MINUTE_MS);
      await waitForRetry(2);
      run(["dispatcher", "send", "--message", NEWS]);
      await waitForRetry(3);
      expect(readStatus().retry?.number).toBe(3);
      expect(prompt(4)).toContain(NEWS);
      advanceClock(15 * MINUTE_MS);
      expect(await exitOf(supervisor), log).toBe(1);
      expect(hasStarted(5)).toBe(true);
      expect(hasStarted(6)).toBe(false);
      expect(isAlive(assistantPid)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "waits out a usage limit beyond the three retries, then goes on in a fresh session",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant(
        `if [ "$turn" -ge 2 ] && [ "$turn" -le 6 ]; then ${printRefusal()}; exit 1; fi
${queueThenFinish("")}`,
      );
      run(["dispatcher", "send", "--message", NEWS]);
      await waitForRefusals(1);
      const { lastTurn, retry } = readStatus();
      expect(lastTurn).toMatchObject({ failure: `exit reason usage_limit: ${CLAUDE_LIMIT}` });
      expect(retry).toMatchObject({
        usageLimit: { since: lastTurn?.endedAt, resetsAt: CLAUDE_LIMIT_RESETS_AT },
      });
      expect(retry?.number).toBeUndefined();
      expect(Date.parse(retry?.dueAt ?? "") - Date.parse(lastTurn?.endedAt ?? "")).toBe(QUARTER_MS);
      for (let refusals = 2; refusals <= 5; ++refusals) {
        advanceClock(QUARTER_MS);
        await waitForRefusals(refusals);
      }
      expect(isAlive(assistantPid)).toBe(true);
      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      // The refused attempts stay in the session that they resumed.
      expect(JSON.parse(run(["dispatcher", "stats", "--json"]))).toMatchObject([
        { turns: 1, endReason: "context" },
        { turns: 1, endReason: "done" },
      ]);
      expect(prompt(2)).not.toContain("limit is now lifted");
      expect(prompt(7)).toContain("limit is now lifted");
      expect(prompt(7)).toContain(NEWS);
    },
    TEST_TIMEOUT_MS,
  );

  // A cron may start the dispatcher during the outage.
  it(
    "waits for a usage limit that refuses the first turn, counted from this run",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" -le 2 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: "exit 1",
      });
      const stopped = startSupervisor(["--message", REQUEST]);
      await waitForRefusals(1);
      run(["dispatcher", "stop"]);
      expect(await exitOf(stopped)).toBe(143);

      const supervisor = startSupervisor([]);
      await waitForRefusals(2);
      const { lastTurn, retry } = readStatus();
      expect(retry?.usageLimit?.since).toBe(lastTurn?.endedAt);
      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(readStatus().messages.map(({ body }) => body)).toEqual([REQUEST]);
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    {
      cause: "an expired login",
      failure: `${printJsonLines({ type: "assistant", error: "authentication_failed", message: { content: [] } })}
  exit 1`,
      exitReason: "auth_required",
    },
    {
      cause: "a turn that a signal stopped",
      // The parent of the agent is the process of the turn.
      failure: `kill -TERM $PPID
  exec sleep 300`,
      exitReason: "terminated",
    },
  ])(
    "ends at once on $cause, after a turn that succeeded",
    async ({ failure, exitReason }) => {
      const { supervisor } = await startLongAssistant(
        `if [ "$turn" = 2 ]; then
  ${failure}
fi
${queueThenFinish("")}`,
      );
      run(["dispatcher", "send", "--message", NEWS]);
      expect(await exitOf(supervisor), log).toBe(1);
      expect(log).toContain(exitReason);
      expect(readStatus()).toMatchObject({
        lastTurn: { failure: `exit reason ${exitReason}` },
        retry: null,
      });
      expect(hasStarted(3)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  // A second message would contradict the request, by saying that none was given.
  it(
    "takes a message sent after the end of a loop as the request of the next one",
    async () => {
      installFakeClaude({
        dispatcher: printReport("dispatcher-1", DONE_REPORT),
        assistant: "exit 1",
      });
      expect(await exitOf(startSupervisor([])), log).toBe(0);
      run(["dispatcher", "send", "--message", REQUEST]);
      expect(await exitOf(startSupervisor([])), log).toBe(0);
      const { messages } = readStatus();
      expect(messages.map(({ body }) => body)).toEqual([REQUEST]);
    },
    TEST_TIMEOUT_MS,
  );
});

/** A supervisor whose first turn has ended, and whose assistant runs until it is stopped. */
async function startLongAssistant(dispatcher = queueThenFinish("")) {
  installFakeClaude({
    dispatcher,
    assistant: `${printJsonLines({ type: "system", subtype: "init", session_id: "assistant-1" })}
echo $$ > ${quote(assistantPidFile())}
exec sleep 300`,
  });
  const supervisor = startSupervisor(["--message", REQUEST]);
  await waitUntil(() => {
    if (!existsSync(assistantPidFile())) return false;
    const { session, runningRuns } = readStatus();
    return session?.turns === 1 && runningRuns.length === 1;
  }, "the first turn has ended and the assistant runs");
  return { supervisor, assistantPid: readAssistantPid() };
}

/** The failed turn is handled, and the retry of that number is awaited. */
function waitForRetry(number: number): Promise<void> {
  return waitUntil(() => log.includes(`retry ${number} of 3`), `retry ${number} is awaited`);
}

/** The supervisor awaits the attempt that follows that number of refusals by a usage limit. */
function waitForRefusals(count: number): Promise<void> {
  return waitUntil(
    () => log.split("usage limit since").length > count,
    `refusal ${count} is handled`,
  );
}

/** Makes `Date.now()` of the CLI follow `advanceClock`. Returns the Node options that load it. */
function installClock(): string {
  const preload = join(base, "clock.mjs");
  writeFileSync(clockFile(), "0");
  writeFileSync(
    preload,
    `import { readFileSync } from "node:fs";
const now = Date.now;
Date.now = () => now() + Number(readFileSync(${JSON.stringify(clockFile())}, "utf8"));
`,
  );
  return `--import=${pathToFileURL(preload).href}`;
}

function advanceClock(ms: number): void {
  writeFileSync(clockFile(), String(Number(readFileSync(clockFile(), "utf8")) + ms));
}

function clockFile(): string {
  return join(base, "clock-offset");
}

function assistantPidFile(): string {
  return join(base, "assistant-pid");
}

function readAssistantPid(): number {
  return Number(readFileSync(assistantPidFile(), "utf8"));
}

/** The next `dispatcher run`: its fresh session gets the interrupted run, not the request. */
async function continueLoop(): Promise<void> {
  expect(await exitOf(startSupervisor([])), log).toBe(0);
  expect(prompt(2)).toContain("dispatcher status");
  expect(prompt(2)).toContain("assistant-1");
  expect(prompt(2)).not.toContain(REQUEST);
  expect(readStatus()).toMatchObject({
    session: { turns: 1, endReason: "done" },
    messages: [{ body: REQUEST }],
  });
}

function isAlive(pid: number): boolean {
  return !isProcessGone(pid, null);
}

function printReport(sessionId: string, result: string): string {
  return printJsonLines({ type: "result", result, session_id: sessionId });
}

function printError(sessionId: string, result: string): string {
  return printJsonLines({ type: "result", is_error: true, result, session_id: sessionId });
}

function printRefusal(): string {
  return printJsonLines(...refusedClaudeStream("dispatcher-1"));
}

// The first turn queues an assistant; the second one ends the loop.
function queueThenFinish(options: string): string {
  const cli = `${quote(process.execPath)} ${quote(ALIGNFIRST_BIN)}`;
  return `if [ "$turn" = 1 ]; then
  ${cli} assistant new --ticket 7 --message go ${options} >&2 || exit 1
  ${printReport("dispatcher-1", "One assistant queued.")}
else
  ${printReport("dispatcher-1", FINAL_REPORT)}
fi`;
}

/** A `claude` that answers by its role. It keeps the prompt of each turn of the dispatcher. */
function installFakeClaude(roles: { dispatcher: string; assistant: string }): void {
  const promptFile = join(base, "bin", "claude-prompt.txt");
  const fake = installFakeAgent(
    base,
    "claude",
    `if [ "$ALIGNFIRST_DISPATCHER" = 1 ]; then
turn=1
while [ -e ${quote(base)}/turn-$turn.txt ]; do turn=$((turn + 1)); done
cp ${quote(promptFile)} ${quote(base)}/turn-$turn.txt
${roles.dispatcher}
else
${roles.assistant}
fi`,
  );
  env = { ...env, PATH: fake.path };
}

function prompt(turn: number): string {
  return readFileSync(promptPath(turn), "utf8");
}

function hasStarted(turn: number): boolean {
  return existsSync(promptPath(turn));
}

function promptPath(turn: number): string {
  return join(base, `turn-${turn}.txt`);
}

function startSupervisor(args: string[]): ChildProcess {
  const supervisor = spawn(
    process.execPath,
    [ALIGNFIRST_BIN, "dispatcher", "run", "--profile", "test", ...args],
    { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [supervisor.stdout, supervisor.stderr])
    stream?.on("data", (chunk) => {
      log += chunk;
    });
  supervisors.push(supervisor);
  return supervisor;
}

function exitOf(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once("exit", resolve);
  });
}

function run(args: string[]): string {
  const result = spawnSync(process.execPath, [ALIGNFIRST_BIN, ...args], {
    cwd: project,
    env,
    encoding: "utf8",
    timeout: WAIT_MS,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

interface Status {
  id: string;
  session: { turns: number } | null;
  lastTurn: { endedAt: string | null } | null;
  retry: { number?: number; dueAt: string; usageLimit?: { since: string } } | null;
  runningRuns: object[];
  messages: { body: string }[];
}

function readStatus(): Status {
  return JSON.parse(run(["dispatcher", "status", "--json"]));
}

async function waitUntil(isTrue: () => boolean, state: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!isTrue()) {
    if (Date.now() > deadline) throw new Error(`Timed out before: ${state}.`);
    await sleep(100);
  }
}
