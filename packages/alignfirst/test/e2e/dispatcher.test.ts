import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
import { writeConfig, writeSettings } from "../helpers.js";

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
const DAY_MS = 96 * QUARTER_MS;
const LIMIT_REASON = `exit reason usage_limit: ${CLAUDE_LIMIT}`;
const EXPIRED_LOGIN = `${printJsonLines({ type: "assistant", error: "authentication_failed", message: { content: [] } })}
  exit 1`;
// A response of the model, with the size of its context: the run has worked.
const WORK = printJsonLines({
  type: "assistant",
  message: { content: [], usage: { input_tokens: 10 } },
});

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
      const turnFile = /turn 1 .*session file: (\S+)\n/.exec(log)?.[1];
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
      // The supervisor could not close its log: the next one did.
      const [crashed, next] = readLogs();
      expect(crashed.lines.at(-2)).toContain("without closing session 1");
      expect(crashed.lines.at(-1)).toContain(next.path);
      expect(next.lines[0]).toContain(crashed.path);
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
      const [first, second] = readLogs();
      expect(first.lines.at(-1)).toContain("ended: context");
      expect(first.lines.at(-1)).toContain(second.path);
      expect(second.lines[0]).toContain(first.path);
      expect(second.lines.at(-1)).toContain("session 2: done");
      // The user reads there what the terminal showed.
      expect(`${[...first.lines, ...second.lines].join("\n")}\n`).toBe(log);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "finishes its loop when its log cannot be written",
    async () => {
      installFakeClaude({
        dispatcher: printReport("dispatcher-1", FINAL_REPORT),
        assistant: "exit 1",
      });
      // A file, where the directory of the logs goes.
      writeFileSync(join(base, "home", ".alignfirst", "dispatcher-logs"), "");
      expect(await exitOf(startSupervisor(["--message", REQUEST])), log).toBe(0);
      expect(log).toContain(FINAL_REPORT);
      expect(readStatus().session).toMatchObject({ endReason: "done", log: null });
    },
    TEST_TIMEOUT_MS,
  );

  // An expired login, for example: the user repairs it, then repeats the command.
  it(
    "delivers once a request repeated after a first turn that failed",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${EXPIRED_LOGIN}; fi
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
      const [wait] = readStatus().waits;
      expect(wait).toMatchObject({
        cause: "failed_turn",
        attempts: [{ kind: "turn", result: "failed", reason: "exit reason error" }],
      });
      expect(untilNextAttempt(wait)).toBe(MINUTE_MS);
      await sleep(TWO_TICKS_MS);
      expect(hasStarted(3)).toBe(false);
      expect(isAlive(assistantPid)).toBe(true);
      advanceClock(MINUTE_MS);
      await waitUntil(() => readStatus().session?.turns === 2, "the retry has succeeded");
      expect(readStatus().waits).toEqual([]);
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
      expect(prompt(4)).toContain(NEWS);
      advanceClock(15 * MINUTE_MS);
      expect(await exitOf(supervisor), log).toBe(1);
      expect(readStatus().waits).toEqual([]);
      expect(hasStarted(5)).toBe(true);
      expect(hasStarted(6)).toBe(false);
      expect(isAlive(assistantPid)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "probes a usage limit until it is lifted, then resumes the session with its events",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant(
        `if [ "$turn" = 2 ]; then ${printRefusal()}; exit 1; fi
${queueThenFinish("")}`,
        `if [ "$probe" = 1 ]; then ${printRefusal()}; exit 1; fi
if [ "$probe" = 2 ]; then ${printError("probe", OUTAGE)}; exit 1; fi
${printReport("probe", "Hey.")}`,
      );
      run(["dispatcher", "send", "--message", NEWS]);
      await waitForPlannedProbes(1);
      const [wait] = readStatus().waits;
      expect(wait).toMatchObject({
        cause: "usage_limit",
        profile: "test",
        resetsAt: CLAUDE_LIMIT_RESETS_AT,
        attempts: [{ kind: "turn", result: "refused", reason: LIMIT_REASON }],
      });
      expect(untilNextAttempt(wait)).toBe(QUARTER_MS);
      await sleep(TWO_TICKS_MS);
      expect(hasProbed(1)).toBe(false);

      advanceClock(QUARTER_MS);
      await waitForPlannedProbes(2);
      // Another local user must not be able to plant the project settings of the harness there.
      const probeDirectory = readFileSync(join(base, "probe-1.txt"), "utf8").trim();
      expect(probeDirectory.startsWith(join(base, "home"))).toBe(true);
      expect(statSync(probeDirectory).mode & 0o777).toBe(0o700);
      // A message starts a probe at once. Its failure is no refusal: the next one comes after a
      // minute, and the wait goes on.
      run(["dispatcher", "send", "--message", "Any news?"]);
      await waitForPlannedProbes(3);
      expect(hasStarted(3)).toBe(false);
      expect(isAlive(assistantPid)).toBe(true);
      expect(readStatus().waits[0].attempts.slice(1)).toMatchObject([
        { kind: "probe", result: "refused", reason: LIMIT_REASON },
        // Any other provider error stays out of the store: it may hold a credential.
        { kind: "probe", result: "failed", reason: "exit reason error" },
      ]);

      advanceClock(MINUTE_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(readStatus().waits).toEqual([]);
      // The turn that follows the probes resumes the session, which no probe has touched.
      expect(JSON.parse(run(["dispatcher", "stats", "--json"]))).toMatchObject([
        { turns: 2, endReason: "done" },
      ]);
      // The refused turn may have acted: the next one must check the state of the loop.
      expect(prompt(2)).not.toContain("dispatcher status");
      expect(prompt(3)).toContain("dispatcher status");
      expect(prompt(3)).toContain(NEWS);
    },
    TEST_TIMEOUT_MS,
  );

  // Each held run would be refused, then resumed by hand, some without a session to resume.
  it(
    "holds the queued runs of the blocked profile until a probe passes, and starts the others",
    async () => {
      installOtherProfile();
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${printRefusal()}; exit 1; fi
if [ "$turn" = 2 ]; then ${printReport("dispatcher-1", "Noted.")}; exit 0; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: printReport("assistant-1", DONE_REPORT),
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      queueRun(["--ticket", "8"]);
      queueRun(["--ticket", "9", "--profile", "other"]);
      await waitUntil(
        () => readStatus().tickets.some(({ outcome }) => outcome === "done"),
        "a run has ended",
      );
      await sleep(TWO_TICKS_MS);
      expect(readStatus()).toMatchObject({
        tickets: [
          { ticket: "8", phase: "queued" },
          { ticket: "9", outcome: "done" },
        ],
        queuedRuns: [{ ticket: "8", held: true }],
        waits: [{ profile: "test" }],
      });
      expect(log.split("held until").length).toBe(2);

      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(readStatus()).toMatchObject({
        tickets: [
          { ticket: "8", outcome: "done" },
          { ticket: "9", outcome: "done" },
        ],
      });
    },
    TEST_TIMEOUT_MS,
  );

  // The user expects everything to restart without help, whatever restarted the supervisor.
  it(
    "goes on with the wait for a usage limit after a crash, with a probe at once",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        probe: `if [ "$probe" = 1 ]; then ${printRefusal()}; exit 1; fi
${printReport("probe", "Hey.")}`,
        assistant: "exit 1",
      });
      const killed = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      const [opened] = readStatus().waits;
      killed.kill("SIGKILL");
      await exitOf(killed);
      expect(readStatus().waits[0].nextAttemptAt).toBe(null);

      const supervisor = startSupervisor([]);
      await waitForPlannedProbes(2);
      expect(hasProbed(1)).toBe(true);
      expect(readStatus().waits[0].startedAt).toBe(opened.startedAt);
      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(readStatus().messages.map(({ body }) => body)).toEqual([REQUEST]);
      expect(prompt(2)).toContain("dispatcher status");
    },
    TEST_TIMEOUT_MS,
  );

  // The refused turn may have acted, and the user may restart on an account without a limit.
  it(
    "tells the turn of a restart on another profile that the previous attempt was refused",
    async () => {
      installOtherProfile();
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        probe: `${printRefusal()}; exit 1`,
        assistant: "exit 1",
      });
      const stopped = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      stopped.kill("SIGTERM");
      await exitOf(stopped);

      expect(await exitOf(startSupervisor(["--profile", "other"])), log).toBe(0);
      expect(prompt(2)).toContain("dispatcher status");
    },
    TEST_TIMEOUT_MS,
  );

  // The schedule of the first limit would leave 6 hours before the next probe, and nothing after
  // its 35 days.
  it(
    "starts the schedule again on a refusal behind a probe that passed",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" -le 2 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: "exit 1",
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      advanceClock(36 * DAY_MS);
      await waitForPlannedProbes(2);
      const { waits } = readStatus();
      expect(waits).toMatchObject([{ attempts: [{ kind: "turn", result: "refused" }] }]);
      expect(untilNextAttempt(waits[0])).toBe(QUARTER_MS);
      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  // The limit of the assistants must not cost the dispatcher its other tickets.
  it(
    "waits out two limits at once, and gives up one of them without ending",
    async () => {
      installOtherProfile();
      installFakeClaude({
        dispatcher: `if [ "$turn" = 2 ]; then ${printRefusal()}; exit 1; fi
if [ "$turn" = 3 ]; then ${printReport("dispatcher-1", "Noted.")}; exit 0; fi
${queueThenFinish("--profile other")}`,
        probe: `if [ "$FAKE_ACCOUNT" = other ]; then ${printRefusal()}; exit 1; fi
${printReport("probe", "Hey.")}`,
        assistant: `${printJsonLines(...refusedClaudeStream("assistant-1"))}
exit 1`,
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      run(["dispatcher", "send", "--message", NEWS]);
      await waitUntil(() => readStatus().waits.length === 2, "both limits are waited out");

      advanceClock(QUARTER_MS);
      await waitUntil(() => readStatus().session?.turns === 2, "the dispatcher has restarted");
      expect(prompt(3)).toContain(NEWS);
      expect(readStatus()).toMatchObject({
        waits: [{ profile: "other" }],
        queuedRuns: [{ ticket: "7", held: true }],
        pendingEvents: [],
      });

      advanceClock(35 * DAY_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(prompt(4)).toContain("ticket 7");
      expect(prompt(4)).toContain(LIMIT_REASON);
      expect(readStatus()).toMatchObject({
        waits: [],
        tickets: [{ ticket: "7", outcome: "failed" }],
      });
    },
    TEST_TIMEOUT_MS,
  );

  // Such as a failure wrongly classified as a limit: the probes pass, and the run would start again
  // for ever.
  it(
    "tells its dispatcher of a run that is refused again and again although the probes pass",
    async () => {
      installOtherProfile();
      installFakeClaude({
        dispatcher: queueThenFinish("--profile other"),
        assistant: `${printJsonLines(...refusedClaudeStream("assistant-1"))}
exit 1`,
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      for (const probe of [1, 2, 3]) {
        await waitForPlannedProbes(probe);
        advanceClock(QUARTER_MS);
      }
      expect(await exitOf(supervisor), log).toBe(0);
      expect(prompt(2)).toContain(LIMIT_REASON);
      expect(readStatus().tickets).toMatchObject([{ ticket: "7", outcome: "failed" }]);
    },
    TEST_TIMEOUT_MS,
  );

  // The dispatcher expects no event for a limit: it would leave the run.
  it(
    "takes up a run that a usage limit refused after a crash",
    async () => {
      const refuse = join(base, "refuse");
      installFakeClaude({
        dispatcher: queueThenFinish(""),
        assistant: `if [ "$run" = 1 ]; then
  ${WORK}
  while [ ! -e ${quote(refuse)} ]; do sleep 0.1; done
  ${printJsonLines(...refusedClaudeStream("assistant-1"))}
  exit 1
fi
${printReport("assistant-1", DONE_REPORT)}`,
      });
      const killed = startSupervisor(["--message", REQUEST]);
      const runFile = () => readStatus().runningRuns[0]?.sessionFile ?? "";
      await waitUntil(() => existsSync(join(base, "run-1.txt")), "the assistant runs");
      await waitUntil(() => readStatus().session?.turns === 1, "the first turn has ended");
      killed.kill("SIGKILL");
      await exitOf(killed);
      writeFileSync(refuse, "");
      await waitUntil(() => !runFile().endsWith(".running.md"), "the run is refused");

      expect(await exitOf(startSupervisor([])), log).toBe(0);
      expect(hasProbed(1)).toBe(true);
      expect(received(2).args).toContain("--resume");
      // The event of its end alone.
      expect(prompt(2).split("## Event").length).toBe(2);
      expect(prompt(2)).toContain("outcome done");
    },
    TEST_TIMEOUT_MS,
  );

  // Without a successful turn yet, as after a restart during the outage. The next probe of the
  // schedule would come hours later.
  it(
    "retries after a minute a turn that fails behind a lifted limit, and probes again on a refusal",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" = 2 ]; then ${printError("dispatcher-1", OUTAGE)}; exit 1; fi
if [ "$turn" != 4 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: "exit 1",
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      advanceClock(QUARTER_MS);
      await waitForRetry(1);
      const [retry] = readStatus().waits;
      expect(retry).toMatchObject({ cause: "failed_turn" });
      expect(untilNextAttempt(retry)).toBe(MINUTE_MS);

      advanceClock(MINUTE_MS);
      await waitForPlannedProbes(2);
      expect(hasStarted(4)).toBe(false);
      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(hasStarted(5)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  // A limit of the assistants' model or profile leaves the dispatcher its turns: no turn would
  // tell that the limit is lifted. The resume of a conversation that does not exist fails.
  it.each([
    { run: "that worked", work: WORK, resumed: true, message: "code status" },
    { run: "refused at its launch", work: "", resumed: false, message: "go" },
  ])(
    "waits out a usage limit that refuses an assistant alone, and takes up its run $run",
    async ({ work, resumed, message }) => {
      installOtherProfile();
      installFakeClaude({
        dispatcher: queueThenFinish("--profile other"),
        assistant: `if [ "$run" = 1 ]; then
  ${work}
  ${printJsonLines(...refusedClaudeStream("assistant-1"))}
  exit 1
fi
${printReport("assistant-2", DONE_REPORT)}`,
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      await sleep(TWO_TICKS_MS);
      expect(readStatus()).toMatchObject({
        waits: [{ cause: "usage_limit", profile: "other" }],
        queuedRuns: [{ ticket: "7", held: true, sessionId: resumed ? "assistant-1" : null }],
        pendingEvents: [],
      });
      expect(hasStarted(2)).toBe(false);

      advanceClock(QUARTER_MS);
      expect(await exitOf(supervisor), log).toBe(0);
      expect(readFileSync(join(base, "probe-1-account.txt"), "utf8")).toBe("other");
      expect(received(2).args.includes("--resume")).toBe(resumed);
      expect(received(2).prompt).toContain(message);
      // The dispatcher lost no turn on the refusal.
      expect(hasStarted(3)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  // Such as a profile renamed during a wait of several weeks: the cause must be readable, and the
  // dispatcher must restart once it is repaired.
  it(
    "keeps probing when a probe cannot start, and records why",
    async () => {
      installFakeClaude({
        dispatcher: `if [ "$turn" = 1 ]; then ${printRefusal()}; exit 1; fi
${printReport("dispatcher-1", FINAL_REPORT)}`,
        assistant: "exit 1",
      });
      const supervisor = startSupervisor(["--message", REQUEST]);
      await waitForPlannedProbes(1);
      const settings = writeConfig(join(base, "home"), { code: { harness: "claude" } });
      const repaired = readFileSync(settings, "utf8");
      writeFileSync(settings, repaired.replaceAll("test", "renamed"));
      advanceClock(QUARTER_MS);
      await waitForPlannedProbes(2);
      expect(readStatus().waits[0].attempts.at(-1)).toMatchObject({
        kind: "probe",
        result: "failed",
        reason: expect.stringContaining('"test"'),
      });

      writeFileSync(settings, repaired);
      advanceClock(MINUTE_MS);
      expect(await exitOf(supervisor), log).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  // A closed terminal, or `nohup`: a wait may last days.
  it(
    "goes on after a hangup",
    async () => {
      const { supervisor, assistantPid } = await startLongAssistant();
      supervisor.kill("SIGHUP");
      await waitUntil(() => readLogs()[0].lines.at(-1)?.includes("SIGHUP") === true, "it is noted");
      expect(isAlive(assistantPid)).toBe(true);
      run(["dispatcher", "send", "--message", NEWS]);
      expect(await exitOf(supervisor), log).toBe(0);
      // The output is no terminal here: it goes on, as in the file of `nohup`.
      expect(log).toContain(FINAL_REPORT);
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    {
      cause: "an expired login",
      failure: EXPIRED_LOGIN,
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
      expect(readStatus().waits).toEqual([]);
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
async function startLongAssistant(dispatcher = queueThenFinish(""), probe?: string) {
  installFakeClaude({
    dispatcher,
    probe,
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

/** Adds the profile `other`, on another account than the `test` one of the dispatcher. */
function installOtherProfile(): void {
  const test = { harness: "claude" };
  const other = { ...test, env: { FAKE_ACCOUNT: "other" } };
  writeSettings(join(base, "home"), { code: { profiles: { test, other } } });
}

/** The failed turn is handled, and the retry of that number is awaited. */
function waitForRetry(number: number): Promise<void> {
  return waitUntil(() => log.includes(`retry ${number} of 3`), `retry ${number} is awaited`);
}

/** The supervisor has planned that number of probes of a usage limit. */
function waitForPlannedProbes(count: number): Promise<void> {
  return waitUntil(() => log.split("next probe at").length > count, `probe ${count} is planned`);
}

function untilNextAttempt({ startedAt, nextAttemptAt }: Wait): number {
  return Date.parse(nextAttemptAt ?? "") - Date.parse(startedAt);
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

interface FakeRoles {
  dispatcher: string;
  assistant: string;
  /** The probe of a usage limit, which passes by default. `$probe` is its number. */
  probe?: string;
}

/**
 * A `claude` that answers by its role. It keeps the prompt of each turn of the dispatcher, and the
 * prompt and the arguments of each run of an assistant, whose number is `$run`. A run that keeps
 * no session is a probe.
 */
function installFakeClaude(roles: FakeRoles): void {
  const promptFile = join(base, "bin", "claude-prompt.txt");
  const argsFile = join(base, "bin", "claude-args.txt");
  const fake = installFakeAgent(
    base,
    "claude",
    `case " $* " in *" --no-session-persistence "*)
probe=1
while [ -e ${quote(base)}/probe-$probe.txt ]; do probe=$((probe + 1)); done
pwd > ${quote(base)}/probe-$probe.txt
printf %s "$FAKE_ACCOUNT" > ${quote(base)}/probe-$probe-account.txt
${roles.probe ?? printReport("probe", "Hey.")}
exit 0
;;
esac
if [ "$ALIGNFIRST_DISPATCHER" = 1 ]; then
turn=1
while [ -e ${quote(base)}/turn-$turn.txt ]; do turn=$((turn + 1)); done
cp ${quote(promptFile)} ${quote(base)}/turn-$turn.txt
${roles.dispatcher}
else
run=1
while [ -e ${quote(base)}/run-$run.txt ]; do run=$((run + 1)); done
cp ${quote(promptFile)} ${quote(base)}/run-$run.txt
cp ${quote(argsFile)} ${quote(base)}/run-$run-args.txt
${roles.assistant}
fi`,
  );
  env = { ...env, PATH: fake.path };
}

/** What the run of an assistant received, by its number. */
function received(run: number): { prompt: string; args: string[] } {
  return {
    prompt: readFileSync(join(base, `run-${run}.txt`), "utf8"),
    args: readFileSync(join(base, `run-${run}-args.txt`), "utf8").split("\n"),
  };
}

function hasProbed(probe: number): boolean {
  return existsSync(join(base, `probe-${probe}.txt`));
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

/** Queues the run of a new assistant, as a dispatcher session does. */
function queueRun(options: string[]): void {
  run(["assistant", "new", "--message", "go", ...options], {
    ALIGNFIRST_ASSISTANT_ID: readStatus().id,
    ALIGNFIRST_DISPATCHER: "1",
    CLAUDECODE: "1",
  });
}

function run(args: string[], role: NodeJS.ProcessEnv = {}): string {
  const result = spawnSync(process.execPath, [ALIGNFIRST_BIN, ...args], {
    cwd: project,
    env: { ...env, ...role },
    encoding: "utf8",
    timeout: WAIT_MS,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

interface Status {
  id: string;
  session: { turns: number } | null;
  waits: Wait[];
  tickets: { outcome: string | null }[];
  runningRuns: { sessionFile: string | null }[];
  messages: { body: string }[];
}

interface Wait {
  startedAt: string;
  nextAttemptAt: string | null;
  attempts: object[];
}

function readStatus(): Status {
  return JSON.parse(run(["dispatcher", "status", "--json"]));
}

/** The log of each dispatcher session, as `dispatcher stats` locates it. */
function readLogs(): { path: string; lines: string[] }[] {
  const stats: { log: string }[] = JSON.parse(run(["dispatcher", "stats", "--json"]));
  return stats.map(({ log: path }) => ({
    path,
    lines: readFileSync(path, "utf8").trimEnd().split("\n"),
  }));
}

async function waitUntil(isTrue: () => boolean, state: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!isTrue()) {
    if (Date.now() > deadline) throw new Error(`Timed out before: ${state}.`);
    await sleep(100);
  }
}
