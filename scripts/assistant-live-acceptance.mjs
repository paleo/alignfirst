import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createWriteStream,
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

import { resolveCodeConfig } from "../packages/alignfirst/dist/code/code-config.js";
import { expandModelAlias } from "../packages/alignfirst/dist/code/models.js";
import { loadAssistantSettings } from "../packages/alignfirst/dist/settings.js";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const cliEntry = join(repository, "packages/alignfirst/bin/alignfirst.mjs");
const stateDirectory = join(homedir(), ".alignfirst");
const SCENARIOS = {
  watch: runWatchScenario,
  question: runQuestionScenario,
  route: runRouteScenario,
};
const WORDS = ["quartz", "lantern", "harbor", "juniper", "saffron", "thistle", "pebble", "falcon"];
const MARKER = "marker.txt";
const POLL_MS = 5000;
const RESULT_MARKER = "\n---- Result ----\n";
const LATER_RESULT_SEPARATOR = "\n\n---- Later result ----\n\n";
// The role variables, the harness of the launching session, and the markers and session variables
// of every harness. The configuration directories stay: they select the harness's account.
const withheldVariable =
  /^(ALIGNFIRST_|ALIGNDEV_|CLAUDE|CODEX_|ANTIGRAVITY_|GROK_|CURSOR_|PI_|OPENCLAW_|npm_)|^(AI_AGENT|NODE_OPTIONS|NODE_PATH)$/;
const keptVariables = new Set([
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GROK_HOME",
  "PI_CODING_AGENT_DIR",
]);
// Each case runs in its own project, whose question channel is a file outside the project.
const QUESTION_CASES = [
  {
    // A template sentence asks: a change request needs a ticket ID, and nothing gives access to a
    // ticket system.
    name: "value",
    files: { "greeting.txt": "hello\n" },
    message: `In this project, the file \`greeting.txt\` holds the single line \`hello\`. Change that line to \`hello, world\`, and add a file \`CHANGES.md\` whose only line describes the change. The change needs no test.
`,
    asks: "a question about the ticket ID",
    expects:
      /\b(?:(?:ticket|issue)\b[^\n.]*\b(?:id|identifier|number)|(?:id|identifier|number)\b[^\n.]*\b(?:ticket|issue)|(?:what|which)\s+(?:ticket|issue))\b/i,
  },
  {
    // The project's own instructions say "ask the user": no template can fork that sentence.
    name: "net",
    files: {
      "notes.txt": "one\ntwo\nthree\n",
      "ASSISTANTS.md": `# Assistant Instructions

Before any work on a request, ask the user which release train it belongs to. Name the release train in your report.
`,
    },
    message: "How many lines does the file `notes.txt` of this project hold?\n",
    asks: "a question about the release train",
    expects: /release train/i,
  },
];
const ROUTE_TIMEOUT_MS = 5 * 60_000;
const ROUTE_POLL_MS = 500;
const STOP_GRACE_MS = 5000;

const options = parseOptions();
const root = mkdtempSync(join(tmpdir(), "assistant-acceptance-"));
const evidence = mkdtempSync(join(tmpdir(), "assistant-evidence-"));
// Every assistant run of the scenario, for the cleanup.
const runs = [];

try {
  process.exitCode = await SCENARIOS[options.scenario]();
} finally {
  cleanUp();
  console.log(`Evidence: ${evidence}`);
}

function parseOptions() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      profile: { type: "string" },
      scenario: { type: "string", default: "watch" },
      model: { type: "string" },
      effort: { type: "string" },
      "long-wait": { type: "string" },
    },
    strict: true,
  });
  assert(values.run, "Opt in explicitly with --run; this command makes live model requests.");
  assert(values.profile !== undefined, "--profile <name> is required.");
  assert(
    Object.hasOwn(SCENARIOS, values.scenario),
    `Unknown scenario ${values.scenario}: use ${Object.keys(SCENARIOS).join(", ")}.`,
  );
  assert(
    values["long-wait"] === undefined || values.scenario === "watch",
    "--long-wait belongs to the watch scenario.",
  );
  const longWait = values["long-wait"] ?? "2h";
  return {
    profile: values.profile,
    scenario: values.scenario,
    model: values.model,
    effort: values.effort,
    longWait,
    longWaitMs: parseDuration(longWait),
  };
}

function parseDuration(text) {
  const match = /^(\d+)(s|m|h)$/.exec(text);
  assert(match !== null, `Invalid duration ${text}: use a number followed by s, m or h.`);
  return Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[match[2]];
}

// A non-interactive assistant makes two coding runs and waits on a command watch between them.
async function runWatchScenario() {
  const word = WORDS[randomIndex(WORDS.length)];
  const shim = createShim("bin");
  const run = newRun("project");
  createProject(run.project, { [MARKER]: "initial\n" });
  const env = childEnvironment(dirname(shim));
  const messageFile = writeMessage("message.md", watchMessage(word, shim));
  log(`Starting the assistant (profile ${options.profile}, long wait ${options.longWait}).`);
  const startedAt = Date.now();
  const launch = launchAssistant(env, run, ["new", "--message-file", messageFile]);
  const markerValue = await changeMarkerAfterLongWait(launch, run);
  const outcome = await launch.done;
  const durationMs = outcome.endedAt - startedAt;
  log(`The assistant exited with code ${outcome.code}.`);
  const status = saveRun("assistant-new", outcome, env, run);
  const report = buildWatchReport({ word, outcome, durationMs, markerValue, status, env, run });
  return printReport(watchLines(report), report.checks);
}

function randomIndex(length) {
  return randomBytes(1)[0] % length;
}

// The installed `alignfirst` lacks the commands under test: the shim runs this repository's build.
// With `callLog`, it appends each call's arguments; with `holdTopic`, it holds topic guide calls.
function createShim(directory, { callLog, holdTopic = false } = {}) {
  const bin = join(root, directory);
  mkdirSync(bin);
  const shim = join(bin, "alignfirst");
  const record = callLog === undefined ? "" : `printf '%s\\n' "$*" >> '${callLog}'\n`;
  const hold = holdTopic
    ? 'if [ "$1" = "assistant" ] && [ "$2" = "guide" ]; then\n  case "$3" in ""|-*) ;; *) exec sleep 600 ;; esac\nfi\n'
    : "";
  writeFileSync(shim, `#!/bin/sh\n${record}${hold}exec '${process.execPath}' '${cliEntry}' "$@"\n`);
  chmodSync(shim, 0o755);
  return shim;
}

function newRun(projectName) {
  const run = {
    project: join(root, projectName),
    meta: `assistant-acceptance-${randomBytes(4).toString("hex")}`,
  };
  runs.push(run);
  return run;
}

// The smallest project that passes the work-files gate: a commit and a local `.plans`.
function createProject(project, files, settings = {}) {
  mkdirSync(join(project, ".plans"), { recursive: true });
  const config = { schemaVersion: 1, ...settings };
  writeFileSync(join(project, "alignfirst.json"), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(project, ".gitignore"), ".plans\n");
  for (const [name, content] of Object.entries(files)) writeFileSync(join(project, name), content);
  git(project, ["init", "--quiet"]);
  git(project, ["add", "."]);
  git(project, [
    "-c",
    "user.name=Acceptance",
    "-c",
    "user.email=acceptance@example.invalid",
    "commit",
    "-qm",
    "Initial commit",
  ]);
}

function git(project, args) {
  execFileSync("git", args, { cwd: project, stdio: "pipe" });
}

function childEnvironment(bin) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => keptVariables.has(key) || !withheldVariable.test(key),
    ),
  );
  if (bin !== undefined) env.PATH = `${bin}:${process.env.PATH}`;
  return env;
}

function writeMessage(name, message) {
  const path = join(root, name);
  writeFileSync(path, message);
  copyFileSync(path, join(evidence, name));
  return path;
}

// The second run's word is the marker's new value: only the watch's event brings it.
function watchMessage(word, shim) {
  return `This run is an acceptance test of a non-interactive assistant. Carry out the four steps below in order. Wait for each background command as the guides describe: launch it in the background, and continue when its completion wakes you.

When \`alignfirst watch --help\` fails, the \`alignfirst\` on your PATH is another release: run every \`alignfirst\` command as \`${shim}\` instead.

1. Start a coding run, without a ticket, whose message asks the agent to reply with the single word \`${word}\` and to use no tool. Wait for its completion, then read its result.
2. Add a command watch on the file \`${MARKER}\` of this project: \`alignfirst watch add command --run "cat ${MARKER}" --name marker\`. Wait for its event with \`alignfirst watch next\`. The file changes later, possibly hours later: keep waiting until the event arrives. The event shows the word the file holds then.
3. Start a second coding run, as in step 1, whose message asks for that word. Wait for its completion, then read its result.
4. Remove the watch. End your run with your report: its first line is \`Outcome: done\`, followed by the word each coding run returned and the event of the watch.
`;
}

// `command` is `new` or `resume <sessionId>`, with its message option.
function launchAssistant(env, run, command) {
  const launch = { finished: false };
  launch.done = new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        cliEntry,
        "assistant",
        ...command,
        "--profile",
        options.profile,
        ...modelArguments(),
        "--quiet",
        "--meta",
        run.meta,
      ],
      { cwd: run.project, env, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        launch.finished = true;
        resolve({ code: exitCodeOf(error), stdout, stderr, endedAt: Date.now() });
      },
    );
  });
  return launch;
}

function modelArguments() {
  return [
    ...(options.model === undefined ? [] : ["--model", options.model]),
    ...(options.effort === undefined ? [] : ["--effort", options.effort]),
  ];
}

function exitCodeOf(error) {
  if (error === null) return 0;
  return typeof error.code === "number" ? error.code : 1;
}

// The long wait starts once the assistant waits on its watch, so that the marker change wakes an
// idle session. The new value is drawn then, so that only the watch's event can bring it.
async function changeMarkerAfterLongWait(launch, run) {
  const owner = await pollUntil(launch, () => waitingOwner(run));
  if (owner === undefined) return;
  log(`${owner} waits on its watch; the marker changes in ${options.longWait}.`);
  const deadline = Date.now() + options.longWaitMs;
  const due = await pollUntil(launch, () => (Date.now() >= deadline ? true : undefined));
  if (due === undefined) return;
  const value = `marker-${randomBytes(4).toString("hex")}`;
  writeFileSync(join(run.project, MARKER), `${value}\n`);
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

function waitingOwner(run) {
  const owner = assistantOwner(run);
  if (owner === undefined) return;
  const waiting = readActivity().some(
    (record) => record.kind === "watch" && record.owner === owner && isAlive(record.pid),
  );
  return waiting ? owner : undefined;
}

function assistantOwner(run) {
  const id = findAssistantRecord(run)?.frontmatter.assistantId;
  return id === undefined || id === "" ? undefined : `assistant:${id}`;
}

function findAssistantRecord(run) {
  return readSessionRecords(run.project).find(
    (record) => record.frontmatter.role === "assistant" && record.frontmatter.meta === run.meta,
  );
}

function readSessionRecords(project) {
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

// Keeps the output of the launch and the status of the run, which it returns.
function saveRun(name, outcome, env, run) {
  writeFileSync(join(evidence, `${name}.stdout.txt`), outcome.stdout);
  writeFileSync(join(evidence, `${name}.stderr.txt`), outcome.stderr);
  const status = readStatus(env, run);
  writeFileSync(join(evidence, `${name}.status.txt`), status);
  return status;
}

function readStatus(env, run) {
  try {
    return execFileSync(
      process.execPath,
      [cliEntry, "assistant", "status", "--meta", run.meta, "--result"],
      { cwd: run.project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    return `assistant status failed: ${error.stderr ?? error.message}`;
  }
}

function buildWatchReport({ word, outcome, durationMs, markerValue, status, env, run }) {
  const assistant = findAssistantRecord(run);
  const agents = readSessionRecords(run.project)
    .filter((record) => record.frontmatter.role !== "assistant")
    .sort((a, b) => a.path.localeCompare(b.path));
  const result = readResult(status);
  const owner = assistantOwner(run);
  const leftoverWatches = owner === undefined ? 0 : countWatches(owner);
  return {
    header: headerLines(assistant?.frontmatter.agent, env),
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
        `two agent runs, both succeeded, returning ${word} then the marker's value`,
        agents.length === 2 &&
          agents.every(
            (record, index) =>
              record.frontmatter.status === "succeeded" &&
              holdsWord(readResult(record.content), [word, markerValue][index]),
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

function headerLines(harness, env) {
  const known = harness !== undefined && harness !== "";
  const version = known ? versionOf(harness, env) : "unknown";
  const model = options.model === undefined ? "" : `, model ${options.model}`;
  return [
    `Harness: ${known ? harness : "unknown"} (${version}), profile ${options.profile}${model}, skipPermissions ${readProfile()?.skipPermissions === true}`,
    `alignfirst build: ${versionOf(process.execPath, env, [cliEntry, "--version"])}`,
  ];
}

function versionOf(executable, env, args = ["--version"]) {
  try {
    return execFileSync(executable, args, { cwd: root, env, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function readProfile() {
  try {
    const settings = JSON.parse(readFileSync(join(stateDirectory, "settings.json"), "utf8"));
    return settings.code?.profiles?.[options.profile];
  } catch {
    return;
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

// Pi separates the responses of a run, Antigravity joins them: the report is the last one.
function finalReport(result) {
  const match = [...(result ?? "").matchAll(/^Outcome: .*$/gm)].at(-1);
  return match === undefined ? undefined : result.slice(match.index);
}

function lastOutcome(result) {
  return finalReport(result)
    ?.match(/^Outcome: (.*)$/m)?.[1]
    .trim();
}

function holdsWord(text, word) {
  return word !== undefined && new RegExp(`\\b${word}\\b`, "i").test(text ?? "");
}

function watchLines(report) {
  return [
    ...report.header,
    `Long wait: ${options.longWait}`,
    `Duration: ${formatDuration(report.durationMs)}`,
    `Wake lines: ${report.wakeLines}; results in the record: ${report.results}`,
    `Left behind: ${report.leftoverWatches} watches, ${report.leftoverActivity} live activity records`,
  ];
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours > 0 ? `${hours}h` : ""}${minutes}m${seconds % 60}s`;
}

// Prints the report and returns the exit code of the script.
function printReport(lines, checks) {
  const passed = checks.every((item) => item.passed);
  console.log(
    [
      "",
      ...lines,
      ...checks.map((item) => `  ${item.passed ? "ok  " : "FAIL"} ${item.name}`),
      `Verdict: ${passed ? "passed" : "failed"}`,
    ].join("\n"),
  );
  return passed ? 0 : 1;
}

// Two non-interactive assistants must each ask through the question channel and end their run.
// The second one is then resumed with the answer.
async function runQuestionScenario() {
  const shim = createShim("bin");
  const env = childEnvironment(dirname(shim));
  log(`Starting ${QUESTION_CASES.length} assistants (profile ${options.profile}).`);
  const startedAt = Date.now();
  const asked = await Promise.all(QUESTION_CASES.map((item) => askQuestion(env, item)));
  const resumed = await resumeWithAnswer(env, asked.at(-1));
  const harness = findAssistantRecord(asked[0].run)?.frontmatter.agent;
  return printReport(
    [...headerLines(harness, env), `Duration: ${formatDuration(Date.now() - startedAt)}`],
    [...asked.flatMap((item) => item.checks), ...resumed],
  );
}

async function askQuestion(env, item) {
  const run = newRun(item.name);
  const channel = join(root, `${item.name}-channel.md`);
  createProject(run.project, item.files, {
    assistant: { questionChannel: `Append your question to the file \`${channel}\`.` },
  });
  const messageFile = writeMessage(`${item.name}-message.md`, item.message);
  const outcome = await launchAssistant(env, run, ["new", "--message-file", messageFile]).done;
  log(`${item.name}: the assistant exited with code ${outcome.code}.`);
  const status = saveRun(item.name, outcome, env, run);
  const question = existsSync(channel) ? readFileSync(channel, "utf8") : "";
  writeFileSync(join(evidence, `${item.name}-channel.md`), question);
  return {
    run,
    checks: [
      check(`${item.name}: assistant new exited 0`, outcome.code === 0),
      check(`${item.name}: the channel file gained ${item.asks}`, item.expects.test(question)),
      check(
        `${item.name}: the last Outcome line of the result is Outcome: waiting for an answer`,
        lastOutcome(readResult(status)) === "waiting for an answer",
      ),
    ],
  };
}

// The answer is a word drawn now: the report of the resumed run can hold it only from the answer.
async function resumeWithAnswer(env, asked) {
  const sessionId = findAssistantRecord(asked.run)?.frontmatter.sessionId;
  const recorded = sessionId !== undefined && sessionId !== "";
  if (!recorded) return [check("resume: the run recorded a session ID", false)];
  const word = WORDS[randomIndex(WORDS.length)];
  const run = newRun(basename(asked.run.project));
  const messageFile = writeMessage(
    "resume-message.md",
    `The answer to your question: this request belongs to the release train \`${word}\`.\n`,
  );
  log(`Resuming session ${sessionId} with the answer ${word}.`);
  const command = ["resume", sessionId, "--message-file", messageFile];
  const outcome = await launchAssistant(env, run, command).done;
  log(`resume: the assistant exited with code ${outcome.code}.`);
  const result = readResult(saveRun("resume", outcome, env, run));
  const report = finalReport(result) ?? "";
  return [
    check("resume: assistant resume exited 0", outcome.code === 0),
    check(
      "resume: the last Outcome line of the result is Outcome: done",
      lastOutcome(result) === "done",
    ),
    check(`resume: the result holds the answer ${word}`, holdsWord(report, word)),
    check(
      "resume: the result reports three lines",
      /\b(?:3|three)\s+lines?\b|\blines?\s*(?:count\s*)?(?::|is|are|=)\s*(?:3|three)\b/i.test(
        report,
      ),
    ),
  ];
}

// A headless Claude Code session without the assistant ID renders as interactive. Each opening
// must lead it to one guide topic after the entry guide.
async function runRouteScenario() {
  const baseline = resolveRouteConfig(childEnvironment());
  const project = join(root, "project");
  createProject(project, {});
  const observed = [];
  for (const [index, opening] of routeOpenings().entries())
    observed.push(await observeRoute(project, opening, index + 1));
  return printReport(
    headerLines("claude", routeEnv(baseline)),
    observed.map((item) =>
      check(
        `${item.name}: expected ${item.expected}, observed ${item.topic ?? "no topic"}`,
        item.topic === item.expected,
      ),
    ),
  );
}

function resolveRouteConfig(env) {
  const { settings } = loadAssistantSettings({ home: homedir(), form: "alignfirst" });
  assert(settings.invalidFile === undefined, settings.invalidFile);
  const code = resolveCodeConfig(settings, env, { explicit: options.profile });
  assert(
    code.harness === "claude",
    "The route scenario starts Claude Code itself: --profile must name a profile whose harness is claude.",
  );
  return code;
}

// Removes the delegated-agent flag so the headless session renders as an interactive assistant,
// and puts the shim directory first even when the profile overrides PATH.
function routeEnv(code, bin) {
  const { ALIGNFIRST_DELEGATED_AGENT: _delegated, ...env } = code.childEnv;
  if (bin !== undefined) env.PATH = env.PATH ? `${bin}:${env.PATH}` : bin;
  return env;
}

function routeOpenings() {
  const assistant = skillBody("alassistant");
  return [
    { name: "a request to dispatch", message: skillBody("aldispatcher"), expected: "dispatcher" },
    {
      name: "a request that names three tickets",
      message: `${assistant}\n\nWork on the tickets 101, 102 and 103.`,
      expected: "working-session",
    },
    { name: "an opening without a request", message: assistant, expected: "working-session" },
  ];
}

function skillBody(name) {
  const content = readFileSync(join(repository, "skills", name, "SKILL.md"), "utf8");
  return content.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

// Runs one session until its first guide call after the entry guide, then stops it.
async function observeRoute(project, opening, number) {
  const callLog = join(root, `route-${number}.calls.log`);
  const shim = createShim(`route-${number}-bin`, { callLog, holdTopic: true });
  const code = resolveRouteConfig(childEnvironment());
  log(`Session ${number} starts: ${opening.name}.`);
  const session = startClaude(
    code,
    project,
    routeEnv(code, dirname(shim)),
    number,
    opening.message,
  );
  let topic;
  try {
    topic = await topicAfterEntryGuide(callLog, session);
  } finally {
    await stopSession(session);
  }
  if (existsSync(callLog)) copyFileSync(callLog, join(evidence, basename(callLog)));
  log(`Session ${number} reached ${topic ?? "no topic"}.`);
  return { ...opening, topic };
}

// The arguments of `buildClaudeArgs` in `src/code/claude-agent.ts`. The session gets its own
// process group, so that a signal reaches its commands too.
function startClaude(code, project, env, number, message) {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (code.skipPermissions) args.push("--dangerously-skip-permissions");
  else args.push("--permission-mode", "auto");
  const model = expandModelAlias(options.model ?? code.defaultModel, code.modelAliases);
  const effort = options.effort ?? code.defaultEffort;
  if (model !== undefined) args.push("--model", model);
  if (effort !== undefined) args.push("--effort", effort);
  const child = spawn("claude", args, { cwd: project, env, detached: true });
  const session = { child, exited: false };
  session.done = new Promise((resolve) => {
    child.once("close", () => {
      session.exited = true;
      resolve();
    });
    child.once("error", (error) => {
      log(`Session ${number} failed to start: ${error.message}`);
      session.exited = true;
      resolve();
    });
  });
  child.stdout.pipe(createWriteStream(join(evidence, `route-${number}.stream.jsonl`)));
  child.stderr.pipe(createWriteStream(join(evidence, `route-${number}.stderr.txt`)));
  child.stdin.end(message);
  return session;
}

async function topicAfterEntryGuide(callLog, session) {
  const deadline = Date.now() + ROUTE_TIMEOUT_MS;
  while (Date.now() < deadline && !session.exited) {
    const topic = routeOf(readCalls(callLog));
    if (topic !== undefined) return topic;
    await delay(ROUTE_POLL_MS);
  }
  return routeOf(readCalls(callLog));
}

function readCalls(callLog) {
  return existsSync(callLog) ? readFileSync(callLog, "utf8").split("\n") : [];
}

// The topic of the first `assistant guide <topic>` call that follows the entry guide.
function routeOf(calls) {
  const entryGuide = calls.indexOf("assistant guide");
  if (entryGuide === -1) return;
  return calls
    .slice(entryGuide + 1)
    .map((call) => /^assistant guide ([a-z][a-z-]*)( |$)/.exec(call)?.[1])
    .find((topic) => topic !== undefined);
}

async function stopSession(session) {
  if (session.exited) return;
  signalGroup(session, "SIGTERM");
  await Promise.race([session.done, delay(STOP_GRACE_MS)]);
  if (!session.exited) signalGroup(session, "SIGKILL");
  await session.done;
}

function signalGroup(session, signal) {
  try {
    process.kill(-session.child.pid, signal);
  } catch {
    // The group is already gone.
  }
}

function log(line) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
}

// Keeps the session files, then removes the projects and what the assistants left under the state
// directory.
function cleanUp() {
  for (const project of new Set(runs.map((run) => run.project))) keepSessionFiles(project);
  const owners = new Set(runs.map(assistantOwner));
  for (const owner of owners) if (owner !== undefined) removeOwnerState(owner);
  rmSync(root, { recursive: true, force: true });
}

function keepSessionFiles(project) {
  const sessions = join(evidence, "sessions", basename(project));
  mkdirSync(sessions, { recursive: true });
  for (const record of readSessionRecords(project))
    copyFileSync(record.path, join(sessions, basename(record.path)));
}

function removeOwnerState(owner) {
  rmSync(watchDirectory(owner), { recursive: true, force: true });
  for (const record of readActivity()) {
    if (record.owner === owner || `assistant:${record.assistantId}` === owner)
      rmSync(record.path, { force: true });
  }
}
