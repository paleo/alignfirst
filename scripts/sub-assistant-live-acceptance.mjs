import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const cliEntry = join(repository, "packages/alignfirst/bin/alignfirst.mjs");
const stateDirectory = join(homedir(), ".alignfirst");
const WORDS = ["quartz", "lantern", "harbor", "juniper", "saffron", "thistle", "pebble", "falcon"];
const MARKER = "marker.txt";
const POLL_MS = 5000;
const RESULT_MARKER = "\n---- Result ----\n";
const LATER_RESULT_SEPARATOR = "\n\n---- Later result ----\n\n";
// The role variables, the harness of the launching session, and the markers and session variables
// of every harness. The configuration directories stay: they select the harness's account.
const withheldVariable =
  /^(ALIGNFIRST_|ALIGNDEV_|CLAUDE|CODEX_|ANTIGRAVITY_|PI_|OPENCLAW_|npm_)|^(AI_AGENT|NODE_OPTIONS|NODE_PATH)$/;
const keptVariables = new Set(["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR"]);

const options = parseOptions();
const root = mkdtempSync(join(tmpdir(), "sub-assistant-acceptance-"));
const project = join(root, "project");
const evidence = mkdtempSync(join(tmpdir(), "sub-assistant-evidence-"));
const meta = `sub-assistant-acceptance-${randomBytes(4).toString("hex")}`;

try {
  process.exitCode = await run();
} finally {
  cleanUp();
  console.log(`Evidence: ${evidence}`);
}

function parseOptions() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      profile: { type: "string" },
      "long-wait": { type: "string", default: "2h" },
    },
    strict: true,
  });
  assert(values.run, "Opt in explicitly with --run; this command makes live model requests.");
  assert(values.profile !== undefined, "--profile <name> is required.");
  return {
    profile: values.profile,
    longWait: values["long-wait"],
    longWaitMs: parseDuration(values["long-wait"]),
  };
}

function parseDuration(text) {
  const match = /^(\d+)(s|m|h)$/.exec(text);
  assert(match !== null, `Invalid duration ${text}: use a number followed by s, m or h.`);
  return Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[match[2]];
}

async function run() {
  const words = pickWords();
  const shim = createShim();
  createProject();
  const env = childEnvironment(dirname(shim));
  const messageFile = writeMessage(words, shim);
  log(`Starting the sub-assistant (profile ${options.profile}, long wait ${options.longWait}).`);
  const startedAt = Date.now();
  const launch = launchAssistant(env, messageFile);
  const markerValue = await changeMarkerAfterLongWait(launch);
  const outcome = await launch.done;
  const durationMs = outcome.endedAt - startedAt;
  log(`The sub-assistant exited with code ${outcome.code}.`);
  writeFileSync(join(evidence, "assistant-new.stdout.txt"), outcome.stdout);
  writeFileSync(join(evidence, "assistant-new.stderr.txt"), outcome.stderr);
  const status = readStatus(env);
  writeFileSync(join(evidence, "assistant-status.txt"), status);
  const report = buildReport({ words, outcome, durationMs, markerValue, status, env });
  printReport(report);
  return report.checks.every((check) => check.passed) ? 0 : 1;
}

function pickWords() {
  const first = WORDS[randomIndex(WORDS.length)];
  const others = WORDS.filter((word) => word !== first);
  return [first, others[randomIndex(others.length)]];
}

function randomIndex(length) {
  return randomBytes(1)[0] % length;
}

// The installed `alignfirst` lacks the commands under test: the shim runs this repository's build.
function createShim() {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const shim = join(bin, "alignfirst");
  writeFileSync(shim, `#!/bin/sh\nexec '${process.execPath}' '${cliEntry}' "$@"\n`);
  chmodSync(shim, 0o755);
  return shim;
}

// The smallest project that passes the work-files gate: a commit and a local `.plans`.
function createProject() {
  mkdirSync(join(project, ".plans"), { recursive: true });
  writeFileSync(join(project, "alignfirst.json"), '{ "schemaVersion": 1 }\n');
  writeFileSync(join(project, ".gitignore"), ".plans\n");
  writeFileSync(join(project, MARKER), "initial\n");
  git(["init", "--quiet"]);
  git(["add", "."]);
  git([
    "-c",
    "user.name=Acceptance",
    "-c",
    "user.email=acceptance@example.invalid",
    "commit",
    "-qm",
    "Initial commit",
  ]);
}

function git(args) {
  execFileSync("git", args, { cwd: project, stdio: "pipe" });
}

function childEnvironment(bin) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => keptVariables.has(key) || !withheldVariable.test(key),
    ),
  );
  env.PATH = `${bin}:${process.env.PATH}`;
  return env;
}

function writeMessage(words, shim) {
  const message = `This run is an acceptance test of sub-assistants. Carry out the four steps below in order. Wait for each background command as the guides describe: launch it in the background, and continue when its completion wakes you.

When \`alignfirst watch --help\` fails, the \`alignfirst\` on your PATH is another release: run every \`alignfirst\` command as \`${shim}\` instead.

1. Start a coding run, without a ticket, whose message asks the agent to reply with the single word \`${words[0]}\` and to use no tool. Wait for its completion, then read its result.
2. Add a command watch on the file \`${MARKER}\` of this project: \`alignfirst watch add command --run "cat ${MARKER}" --name marker\`. Wait for its event with \`alignfirst watch next\`. The file changes later, possibly hours later: keep waiting until the event arrives.
3. Start a second coding run, as in step 1, whose message asks for the single word \`${words[1]}\`. Wait for its completion, then read its result.
4. Remove the watch. End your run with your report: its first line is \`Outcome: done\`, followed by the word each coding run returned and the event of the watch.
`;
  const path = join(root, "message.md");
  writeFileSync(path, message);
  copyFileSync(path, join(evidence, "message.md"));
  return path;
}

function launchAssistant(env, messageFile) {
  const launch = { finished: false };
  launch.done = new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        cliEntry,
        "assistant",
        "new",
        "--profile",
        options.profile,
        "--quiet",
        "--meta",
        meta,
        "--message-file",
        messageFile,
      ],
      { cwd: project, env, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        launch.finished = true;
        resolve({ code: exitCodeOf(error), stdout, stderr, endedAt: Date.now() });
      },
    );
  });
  return launch;
}

function exitCodeOf(error) {
  if (error === null) return 0;
  return typeof error.code === "number" ? error.code : 1;
}

// The long wait starts once the sub-assistant waits on its watch, so that the marker change wakes
// an idle session. The new value is drawn then: only the watch's event can bring it to the report.
async function changeMarkerAfterLongWait(launch) {
  const owner = await pollUntil(launch, waitingOwner);
  if (owner === undefined) return;
  log(`${owner} waits on its watch; the marker changes in ${options.longWait}.`);
  const deadline = Date.now() + options.longWaitMs;
  const due = await pollUntil(launch, () => (Date.now() >= deadline ? true : undefined));
  if (due === undefined) return;
  const value = `marker-${randomBytes(4).toString("hex")}`;
  writeFileSync(join(project, MARKER), `${value}\n`);
  log(`The marker changed to ${value}.`);
  return value;
}

async function pollUntil(launch, probe) {
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (launch.finished) return;
    await delay(POLL_MS);
  }
}

function waitingOwner() {
  const owner = assistantOwner();
  if (owner === undefined) return;
  const waiting = readActivity().some(
    (record) => record.kind === "watch" && record.owner === owner && isAlive(record.pid),
  );
  return waiting ? owner : undefined;
}

function assistantOwner() {
  const id = findAssistantRecord()?.frontmatter.assistantId;
  return id === undefined || id === "" ? undefined : `assistant:${id}`;
}

function findAssistantRecord() {
  return readSessionRecords().find(
    (record) => record.frontmatter.role === "assistant" && record.frontmatter.meta === meta,
  );
}

function readSessionRecords() {
  const plans = join(project, ".plans");
  if (!existsSync(plans)) return [];
  return readdirSync(plans, { recursive: true })
    .filter((path) => /(^|\/)_sessions\/[^/]+\.md$/.test(path))
    .map((path) => {
      const content = readFileSync(join(plans, path), "utf8");
      return { path: join(plans, path), content, frontmatter: parseFrontmatter(content) };
    });
}

function parseFrontmatter(content) {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(content)?.[1] ?? "";
  return Object.fromEntries(
    block.split("\n").map((line) => {
      const separator = line.indexOf(": ");
      const key = separator === -1 ? line.replace(/:$/, "") : line.slice(0, separator);
      const raw = separator === -1 ? "" : line.slice(separator + 2);
      return [key, raw.startsWith('"') ? JSON.parse(raw) : raw];
    }),
  );
}

function readActivity() {
  const directory = join(stateDirectory, "activity");
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((name) => {
    try {
      return [{ path: join(directory, name), ...JSON.parse(readFileSync(join(directory, name))) }];
    } catch {
      return [];
    }
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function readStatus(env) {
  try {
    return execFileSync(
      process.execPath,
      [cliEntry, "assistant", "status", "--meta", meta, "--result"],
      { cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    return `assistant status failed: ${error.stderr ?? error.message}`;
  }
}

function buildReport({ words, outcome, durationMs, markerValue, status, env }) {
  const assistant = findAssistantRecord();
  const agents = readSessionRecords()
    .filter((record) => record.frontmatter.role !== "assistant")
    .sort((a, b) => a.path.localeCompare(b.path));
  const result = readResult(status);
  const harness = assistant?.frontmatter.agent;
  const owner = assistantOwner();
  const leftoverWatches = owner === undefined ? 0 : countWatches(owner);
  return {
    harness,
    harnessVersion: harness === undefined || harness === "" ? "unknown" : versionOf(harness, env),
    cliVersion: versionOf(process.execPath, env, [cliEntry, "--version"]),
    skipPermissions: profileSkipsPermissions(),
    durationMs,
    wakeLines: assistant?.content.match(/^\[wake\] /gm)?.length ?? 0,
    results: result === undefined ? 0 : result.split(LATER_RESULT_SEPARATOR).length,
    leftoverWatches,
    leftoverActivity: owner === undefined ? 0 : countLiveActivity(owner),
    checks: [
      check("assistant new exited 0", outcome.code === 0),
      check("the status is succeeded", /^status: succeeded$/m.test(status)),
      check("the last Outcome line of the result is Outcome: done", lastOutcome(result) === "done"),
      check(
        `two agent runs, both succeeded, returning ${words.join(" then ")}`,
        agents.length === 2 &&
          agents.every(
            (record, index) =>
              record.frontmatter.status === "succeeded" &&
              holdsWord(readResult(record.content), words[index]),
          ),
      ),
      check("the marker changed while the watch waited", markerValue !== undefined),
      check(
        `the result holds the marker's new value ${markerValue ?? ""}`,
        markerValue !== undefined && (result ?? "").includes(markerValue),
      ),
      check("the watch was removed", owner !== undefined && leftoverWatches === 0),
      check(`the run lasted longer than ${options.longWait}`, durationMs > options.longWaitMs),
    ],
  };
}

function readResult(text) {
  const index = text.lastIndexOf(RESULT_MARKER);
  return index === -1 ? undefined : text.slice(index + RESULT_MARKER.length).trim();
}

function holdsWord(text, word) {
  return new RegExp(`\\b${word}\\b`, "i").test(text ?? "");
}

// Pi separates the responses of a run, Antigravity joins them: the report is the last one.
function lastOutcome(result) {
  return [...(result ?? "").matchAll(/^Outcome: (.*)$/gm)].at(-1)?.[1].trim();
}

function versionOf(executable, env, args = ["--version"]) {
  try {
    return execFileSync(executable, args, { cwd: project, env, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function profileSkipsPermissions() {
  try {
    const settings = JSON.parse(readFileSync(join(stateDirectory, "settings.json"), "utf8"));
    return settings.code?.profiles?.[options.profile]?.skipPermissions === true;
  } catch {
    return false;
  }
}

function countWatches(owner) {
  const directory = watchDirectory(owner);
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter((name) => name.endsWith(".json")).length;
}

// The encoding of `ownerDirectory` in `src/watch/watch-store.ts`.
function watchDirectory(owner) {
  const encoded = encodeURIComponent(owner);
  const safe = encoded.startsWith(".") ? `%2E${encoded.slice(1)}` : encoded;
  return join(stateDirectory, "watches", safe);
}

function countLiveActivity(owner) {
  return readActivity().filter((record) => record.owner === owner && isAlive(record.pid)).length;
}

function check(name, passed) {
  return { name, passed };
}

function printReport(report) {
  const passed = report.checks.every((item) => item.passed);
  console.log(
    [
      "",
      `Harness: ${report.harness ?? "unknown"} (${report.harnessVersion}), profile ${options.profile}, skipPermissions ${report.skipPermissions}`,
      `alignfirst build: ${report.cliVersion}`,
      `Long wait: ${options.longWait}`,
      `Duration: ${formatDuration(report.durationMs)}`,
      `Wake lines: ${report.wakeLines}; results in the record: ${report.results}`,
      `Left behind: ${report.leftoverWatches} watches, ${report.leftoverActivity} live activity records`,
      ...report.checks.map((item) => `  ${item.passed ? "ok  " : "FAIL"} ${item.name}`),
      `Verdict: ${passed ? "passed" : "failed"}`,
    ].join("\n"),
  );
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours > 0 ? `${hours}h` : ""}${minutes}m${seconds % 60}s`;
}

function log(line) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
}

// Keeps the session files, then removes the project and what the sub-assistant left under the
// state directory.
function cleanUp() {
  const records = readSessionRecords();
  const sessions = join(evidence, "sessions");
  mkdirSync(sessions, { recursive: true });
  for (const record of records) copyFileSync(record.path, join(sessions, basename(record.path)));
  const owner = assistantOwner();
  if (owner !== undefined) removeOwnerState(owner);
  rmSync(root, { recursive: true, force: true });
}

function removeOwnerState(owner) {
  rmSync(watchDirectory(owner), { recursive: true, force: true });
  for (const record of readActivity()) {
    if (record.owner === owner || `assistant:${record.assistantId}` === owner)
      rmSync(record.path, { force: true });
  }
}
