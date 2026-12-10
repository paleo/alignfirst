// A fake Pi in RPC mode. With `--startup-dialog`, it asks a confirmation before reading its input,
// as a startup handler of an extension does, and never reads it. Otherwise it answers `get_state`,
// and the task of the first prompt selects a behaviour:
// - "startup-error", "signal": fails before any run;
// - "wait…": never ends its run; "gate…": answers once a `release` file exists;
// - "refuse": refuses the prompt and stays alive;
// - "handled": reports the prompt as handled by an input hook, without a run;
// - "dialog": asks a confirmation and answers only after the reply;
// - "hold N": its first N runs each hold a job, which ends right after the run settles;
// - "keep": its first run holds a job that never ends;
// - anything else: answers with the task.
// Each later prompt starts a run answered with "<task> #<run>", unless its message contains
// "refuse", which Pi refuses, or "withhold", which Pi never answers. Its reply and its run reach
// stdout in one write. The capture file records the prompts and the dialog replies.
import { existsSync, renameSync, writeFileSync } from "node:fs";

if (process.argv.includes("--epipe")) {
  process.stdin.destroy();
  process.exit(0);
}
const capture = {
  pid: process.pid,
  runtime: process.execPath,
  input: undefined,
  prompts: [],
  replies: [],
  env: Object.fromEntries(
    [
      "PI_SESSION_ID",
      "PI_SESSION_FILE",
      "PI_PROVIDER",
      "PI_MODEL",
      "PI_REASONING_LEVEL",
      "PI_OFFLINE",
      "SUBAGENT_TEST_CREDENTIAL",
    ].map((key) => [key, process.env[key]]),
  ),
};
if (process.argv.includes("--startup-dialog")) {
  emit({ type: "extension_ui_request", id: "startup", method: "confirm", title: "Proceed?" });
  setInterval(() => {}, 1000);
} else {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", read);
  process.stdin.on("end", () => process.exit(0));
}
let task;
let runs = 0;
let holds = 0;
let pending = "";
// The events written together, while defined.
let batch;

function read(chunk) {
  pending += chunk;
  let newline = pending.indexOf("\n");
  while (newline !== -1) {
    receive(JSON.parse(pending.slice(0, newline)));
    pending = pending.slice(newline + 1);
    newline = pending.indexOf("\n");
  }
}

function receive(command) {
  if (command.type === "get_state") {
    emit({ id: command.id, type: "response", command: "get_state", success: true, data: {} });
    return;
  }
  if (command.type === "extension_ui_response") {
    capture.replies.push(command);
    save();
    if (command.id === "dialog") answer(task);
    return;
  }
  capture.prompts.push(command);
  if (task !== undefined) {
    save();
    if (command.message.includes("withhold")) return;
    if (command.message.includes("refuse")) {
      respond(command, { success: false, error: "Cannot submit a prompt during compaction." });
      return;
    }
    batch = [];
    respond(command, { success: true });
    run(`${task} #${runs}`);
    process.stdout.write(batch.join(""));
    batch = undefined;
    return;
  }
  capture.input = command.message;
  save();
  task = command.message.slice("Task:\n".length, -"\nEnd of task.".length);
  start(command);
}

function respond(command, response) {
  emit({ id: command.id, type: "response", command: "prompt", ...response });
}

function start(command) {
  if (task === "startup-error") {
    process.stderr.write("No API key found for fixture.\n");
    process.exit(1);
  }
  if (task === "signal") {
    process.kill(process.pid, "SIGTERM");
    return;
  }
  if (task === "refuse") {
    respond(command, { success: false, error: "No API key for fixture." });
    return;
  }
  if (task === "handled") {
    respond(command, { success: true, data: { disposition: "handled" } });
    return;
  }
  respond(command, { success: true });
  if (task.startsWith("wait")) {
    emit({ type: "agent_start" });
    return;
  }
  if (task.startsWith("gate")) {
    emit({ type: "agent_start" });
    const timer = setInterval(() => {
      if (!existsSync("release")) return;
      clearInterval(timer);
      answer(task);
    }, 20);
    return;
  }
  if (task === "dialog") {
    emit({ type: "agent_start" });
    emit({ type: "extension_ui_request", id: "dialog", method: "confirm", title: "Proceed?" });
    return;
  }
  if (task === "keep") {
    ++runs;
    emit({ type: "agent_start" });
    status(1, 0);
    answer(task);
    return;
  }
  if (task.startsWith("hold ")) holds = Number(task.slice("hold ".length));
  run(task);
}

// Pi's extension recovers the held notices before the run opens.
function run(text) {
  const holding = runs < holds;
  if (runs > 0 && holds > 0) status(0, 0);
  ++runs;
  emit({ type: "agent_start" });
  if (holding) status(1, 0);
  answer(text);
  if (holding) status(0, 1);
}

function answer(text) {
  const message = {
    role: "assistant",
    timestamp: runs,
    provider: "fixture",
    model: "local",
    content: [{ type: "text", text }],
    usage: {
      input: 2,
      output: 3,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 5,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
  };
  emit({ type: "message_end", message });
  emit({ type: "agent_settled", aborted: false });
}

function status(running, ended) {
  emit({
    type: "extension_ui_request",
    id: `status-${runs}-${running}-${ended}`,
    method: "setStatus",
    statusKey: "jobs",
    statusText: JSON.stringify({ running, ended }),
  });
}

// Readers count "capture-" files, so the temp name must not match until the content is complete.
function save() {
  writeFileSync(`.capture-${process.pid}.json.tmp`, JSON.stringify(capture));
  renameSync(`.capture-${process.pid}.json.tmp`, `capture-${process.pid}.json`);
}

function emit(event) {
  const line = `${JSON.stringify(event)}\n`;
  if (batch === undefined) process.stdout.write(line);
  else batch.push(line);
}
