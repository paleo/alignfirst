import { createHarnessLoop, type HarnessAction, type HarnessLoop } from "./harness-loop.js";
import type {
  AgentAdapter,
  AgentAssessment,
  AgentDrive,
  AgentProtocolState,
  RunConfig,
} from "./run-agent.js";
import { limitUntil, type UsageLimit } from "./usage-limit.js";

// An agent's cap. An assistant has none: it may wait on its background runs for hours.
const WAKE_TURNS = 10;
const WAKE_PROMPT = "Background jobs ended; their notices are attached. Continue the task.";
const WRAP_UP_PROMPT =
  "Background jobs ended; their notices are attached. This is your final turn: jobs still " +
  "running when it ends are stopped. Stop or record your background work, then report the " +
  "state of the task.";
const SESSION_ID = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;
const MISSING_USAGE = "Pi's latest assistant message did not report valid context usage.";
// The errors of a ChatGPT limit, read in the source of Pi 1.11.0: no refused run was observed. Pi
// gives no code beside the text. The first two come from Sign in with ChatGPT, the others from the
// Codex login.
const CHATGPT_LIMIT =
  /\bsubscription_sharing_usage_limit_exceeded\b|\breached their Subscription Sharing usage limit\b|^Codex error: The usage limit has been reached$/;
// Without the minutes, the same sentence also stands for a short rate limit, or for a plan without
// Codex: each probe would be refused, and the wait would last 35 days.
const CHATGPT_LIMIT_WITH_RESET =
  /^You have hit your ChatGPT usage limit\b.* Try again in ~(\d+) min\.$/;
const STOP_REASONS = new Set([
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
]);

interface PiState extends AgentProtocolState {
  expectedSessionId?: string;
  prompt: string;
  loop: HarnessLoop;
  // RPC commands waiting to be written, one JSON line each.
  pending?: string;
  endInput: boolean;
  wakeTurns: number;
  wakeTurn: number;
  wakeCapped: boolean;
  stopReason?: string;
  settledAborted: boolean;
}

export function createPiAdapter(): AgentAdapter {
  return {
    executable: "pi",
    env: { PI_JOBS_HARNESS: "1" },
    buildArgs: buildPiArgs,
    createState: createPiState,
    interpretLine: interpretPiLine,
    assess: assessPiState,
    isAuthenticationError: isPiAuthenticationError,
    failureMessage: piFailure,
    drive: drivePi,
  };
}

function buildPiArgs(config: RunConfig): string[] {
  const args = ["--mode", "rpc"];
  if (config.executableModel !== undefined) args.push("--model", config.executableModel);
  if (config.effort !== undefined) args.push("--thinking", config.effort);
  if (config.resume !== undefined) args.push("--session", config.resume);
  if (config.restrictTools === true) {
    args.push("--no-tools", "--no-extensions", "--no-skills", "--no-mcp");
  }
  return args;
}

// An assistant has no cap, and wakes at each ended job: it follows several runs and a watch at
// once, and the exit of one must reach it while the others run. An agent wakes once none runs.
function createPiState(config: RunConfig): PiState {
  const assistant = config.role === "assistant";
  const wakeTurns = assistant ? Number.POSITIVE_INFINITY : WAKE_TURNS;
  return {
    expectedSessionId: config.resume,
    prompt: config.prompt,
    loop: createHarnessLoop({ wakeTurns, atCap: "finish", wakeWhileRunning: assistant }),
    endInput: false,
    wakeTurns,
    wakeTurn: 0,
    wakeCapped: false,
    earlierResults: [],
    settledAborted: false,
    protocolComplete: false,
    protocolFailed: false,
    authEvidence: false,
    contextCompacted: false,
    contextTokensError: MISSING_USAGE,
  };
}

// Pi reads stdin only after the extensions' startup handlers, so the identity request can be
// written at once, and a dialog before its answer comes from a startup handler. The prompt follows
// the identity.
function drivePi(_config: RunConfig, state: PiState): AgentDrive {
  return {
    opening: command({ id: "state", type: "get_state" }),
    next() {
      const write = state.pending;
      state.pending = undefined;
      return { write, end: state.endInput };
    },
  };
}

function command(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

function interpretPiLine(line: string, state: PiState): string | undefined {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return invalidProtocol(state, "invalid JSON record");
  }
  if (!isRecord(event) || typeof event.type !== "string") {
    return invalidProtocol(state, "expected an event object with a type");
  }
  const rendered = interpretRecord(event, state);
  const wakeLine = act(state.loop.feed(event), state);
  return rendered ?? wakeLine;
}

function interpretRecord(event: Record<string, unknown>, state: PiState): string | undefined {
  switch (event.type) {
    case "response":
      return captureResponse(event, state);
    case "agent_start":
    case "turn_start":
      supersedeCompletedResponse(state);
      state.stopReason = undefined;
      state.result = undefined;
      state.protocolComplete = false;
      return;
    case "auto_retry_start":
    case "compaction_start":
      state.protocolComplete = false;
      return;
    case "message_start":
      state.protocolComplete = false;
      if (isRecord(event.message) && event.message.role === "assistant") {
        supersedeCompletedResponse(state);
        state.stopReason = undefined;
        state.result = undefined;
        captureUsage(undefined, state);
      }
      return;
    case "message_end":
      return captureMessage(event, state);
    case "agent_settled":
      if (typeof event.aborted !== "boolean") {
        return invalidProtocol(state, "agent_settled requires an aborted boolean");
      }
      state.protocolComplete = true;
      state.settledAborted = event.aborted;
      return;
    case "tool_execution_start":
    case "tool_execution_end":
      return renderTool(event);
    case "compaction_end":
      if (event.aborted === false && isRecord(event.result)) state.contextCompacted = true;
      return;
    case "auto_retry_end":
      if (event.success === false && typeof event.finalError === "string") {
        state.failure = event.finalError;
        state.authEvidence = isPiAuthenticationError(event.finalError);
      }
      return;
    default:
      return;
  }
}

function supersedeCompletedResponse(state: PiState): void {
  if (state.stopReason === "stop" && state.result !== undefined) {
    state.earlierResults.push(state.result);
  }
  state.resultComplete = false;
}

// Pi in RPC mode runs until stdin closes: a failed run closes it so that Pi shuts down.
function invalidProtocol(state: PiState, detail: string): string {
  return failProtocol(state, `Invalid Pi RPC stream: ${detail}.`);
}

function failProtocol(state: PiState, failure: string): string {
  state.protocolFailed = true;
  state.failure = failure;
  state.endInput = true;
  return `[error] ${failure}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function captureResponse(event: Record<string, unknown>, state: PiState): string | undefined {
  if (event.command === "get_state") return captureIdentity(event, state);
  if (event.command !== "prompt") return;
  if (event.success !== true) {
    const error = typeof event.error === "string" ? event.error : "Pi refused the prompt.";
    state.authEvidence = isPiAuthenticationError(error);
    return failProtocol(state, error);
  }
  if (isRecord(event.data) && event.data.disposition === "handled") {
    return failProtocol(state, "Pi handled the prompt as a command; no run followed.");
  }
}

function captureIdentity(event: Record<string, unknown>, state: PiState): string {
  const id = event.success === true && isRecord(event.data) ? event.data.sessionId : undefined;
  if (typeof id !== "string" || !SESSION_ID.test(id)) {
    return invalidProtocol(state, "get_state returned no valid session ID");
  }
  if (state.expectedSessionId !== undefined && id !== state.expectedSessionId) {
    return invalidProtocol(
      state,
      `resumed session ID ${id} differs from ${state.expectedSessionId}`,
    );
  }
  state.sessionId = id;
  queue(state, { id: "prompt", type: "prompt", message: state.prompt });
  return `[init] session ${id}`;
}

// Nothing is sent once stdin must end.
function queue(state: PiState, record: Record<string, unknown>): void {
  if (state.endInput) return;
  state.pending = (state.pending ?? "") + command(record);
}

function captureMessage(event: Record<string, unknown>, state: PiState): string | undefined {
  state.protocolComplete = false;
  const message = event.message;
  if (!isRecord(message) || typeof message.role !== "string") {
    return invalidProtocol(state, "message_end requires a message with a role");
  }
  if (message.role !== "assistant") return;
  captureUsage(message.usage, state);
  if (
    !Array.isArray(message.content) ||
    typeof message.stopReason !== "string" ||
    !STOP_REASONS.has(message.stopReason) ||
    message.content.some(
      (block) =>
        !isRecord(block) ||
        typeof block.type !== "string" ||
        (block.type === "text" && typeof block.text !== "string"),
    )
  ) {
    return invalidProtocol(state, "invalid assistant message_end content or stop reason");
  }
  state.stopReason = message.stopReason;
  const text = message.content
    .flatMap((block: unknown) =>
      isRecord(block) && block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n");
  state.result = text.trim() === "" ? undefined : text;
  state.resultComplete = message.stopReason === "stop";
  // A malformed protocol remains fatal even if a later model response succeeds.
  if (!state.protocolFailed) {
    state.failure = typeof message.errorMessage === "string" ? message.errorMessage : undefined;
  }
  state.usageLimit =
    message.stopReason === "error" && typeof message.errorMessage === "string"
      ? findChatGptLimit(message.errorMessage)
      : undefined;
  state.authEvidence =
    (message.stopReason === "error" || message.stopReason === "aborted") &&
    typeof message.errorMessage === "string" &&
    isPiAuthenticationError(message.errorMessage);
  return state.result ?? (state.failure === undefined ? undefined : `[error] ${state.failure}`);
}

function findChatGptLimit(error: string): UsageLimit | undefined {
  const minutes = CHATGPT_LIMIT_WITH_RESET.exec(error)?.[1];
  if (minutes !== undefined) return limitUntil(Date.now() + Number(minutes) * 60_000);
  return CHATGPT_LIMIT.test(error) ? {} : undefined;
}

function captureUsage(usage: unknown, state: PiState): void {
  state.contextTokens = undefined;
  state.contextTokensError = MISSING_USAGE;
  if (!isRecord(usage)) return;
  let total = 0;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    const count = usage[key];
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return;
    total += count;
  }
  if (!Number.isSafeInteger(total)) return;
  state.contextTokens = total;
  state.contextTokensError = undefined;
}

function renderTool(event: Record<string, unknown>): string | undefined {
  if (typeof event.toolName !== "string") return;
  const outcome =
    event.type === "tool_execution_start" ? "start" : event.isError === true ? "error" : "done";
  return `[tool: ${event.toolName}] ${outcome}`;
}

function act(action: HarnessAction | undefined, state: PiState): string | undefined {
  if (action === undefined || state.endInput) return;
  if (action.type === "reply" && state.sessionId === undefined) return startupDialog(state);
  if (action.type === "reply") queue(state, action.record);
  else if (action.type === "wake") return wake(action.last, state);
  else if (action.type === "finish") {
    state.endInput = true;
    state.wakeCapped = action.capped;
  }
}

// Pi does not read stdin yet, so neither the reply nor the end of stdin reaches it: the runner
// stops it as for a missing identity.
function startupDialog(state: PiState): string {
  state.identityFailure = "A Pi extension opened a dialog during startup; nobody can answer it.";
  return failProtocol(state, state.identityFailure);
}

// The steer behaviour starts a run on an idle Pi, and joins a run that another extension started.
function wake(last: boolean, state: PiState): string {
  ++state.wakeTurn;
  queue(state, {
    id: `wake-${state.wakeTurn}`,
    type: "prompt",
    message: last ? WRAP_UP_PROMPT : WAKE_PROMPT,
    streamingBehavior: "steer",
  });
  const cap = Number.isFinite(state.wakeTurns) ? ` of ${state.wakeTurns}` : "";
  return `[wake] turn ${state.wakeTurn}${cap}: background jobs ended`;
}

function assessPiState(state: PiState): AgentAssessment {
  const succeeded =
    state.sessionId !== undefined &&
    state.protocolComplete &&
    !state.protocolFailed &&
    !state.settledAborted &&
    state.stopReason === "stop" &&
    state.result !== undefined &&
    state.failure === undefined;
  return {
    succeeded,
    sessionId: state.sessionId,
    result: state.result,
    error:
      succeeded || (state.sessionId === undefined && !state.protocolFailed)
        ? undefined
        : piFailure(state),
    authEvidence: state.authEvidence,
    usageLimit: state.usageLimit,
    contextTokens: state.contextTokens,
    contextCompacted: state.contextCompacted,
    contextTokensError: state.contextTokensError,
    wakeCapped: state.wakeCapped,
  };
}

function piFailure(state: PiState): string {
  if (state.failure !== undefined) return state.failure;
  if (state.sessionId === undefined) return "Pi stream ended without valid session identity.";
  if (!state.protocolComplete) return "Pi stream ended before agent_settled.";
  if (state.settledAborted) return "Pi run settled after an abort.";
  if (state.stopReason !== "stop")
    return `Pi final assistant stop reason: ${state.stopReason ?? "missing"}.`;
  return "Pi run settled without a meaningful final assistant result.";
}

function isPiAuthenticationError(message: string): boolean {
  return message
    .split("\n")
    .some(
      (line) =>
        /^(?:Error:\s*)?No API key found for [^\r\n]+\.\s*$/.test(line.trim()) ||
        /^(?:Error:\s*)?Authentication failed for "[^"]+"[.:\s]/.test(line.trim()),
    );
}
