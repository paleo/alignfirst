import { readCodexContext } from "./codex-rollout.js";
import {
  captureNativeSession,
  type AgentAdapter,
  type AgentProtocolState,
  type RunConfig,
} from "./run-agent.js";

// Codex has no switch that removes every tool. These remove its shell, and the run keeps no
// session file; its other tools, MCP servers and hooks remain. Without a shell or writes, the
// repository check protects nothing, so the run works from any directory. The other feature flags
// stay out: their list changes with each release. `--ignore-user-config` stays out too: it drops
// the provider and model settings that a run may need.
const RESTRICTED_TOOLS = [
  "--disable",
  "shell_tool",
  "--disable",
  "unified_exec",
  "--ephemeral",
  "--skip-git-repo-check",
];

export function createCodexAdapter(): AgentAdapter {
  return {
    executable: "codex",
    buildArgs: buildCodexArgs,
    createState: createCodexState,
    interpretLine: interpretCodexLine,
    assess: assessCodexState,
    isAuthenticationError: isCodexAuthenticationMessage,
    failureMessage: missingCodexOutcome,
  };
}

export function buildCodexArgs(config: RunConfig): string[] {
  const args = ["exec", "--json"];
  if (config.skipPermissions) {
    args.push("--dangerously-bypass-approvals-and-sandbox");
  } else {
    args.push("--sandbox", config.restrictTools === true ? "read-only" : "workspace-write");
  }
  if (config.restrictTools === true) args.push(...RESTRICTED_TOOLS);
  // An `exec` option, like `--sandbox`: `exec resume` does not accept it. The session does not
  // store it, so a resume passes it again.
  for (const dir of config.additionalDirectories) args.push("--add-dir", dir);
  if (config.executableModel !== undefined) args.push("--model", config.executableModel);
  // The value is parsed as TOML: a JSON string literal is a valid TOML basic string.
  if (config.effort !== undefined)
    args.push("-c", `model_reasoning_effort=${JSON.stringify(config.effort)}`);
  if (config.resume !== undefined) args.push("resume", config.resume);
  args.push("-");
  return args;
}

export function createCodexState(config?: RunConfig): AgentProtocolState {
  return {
    expectedSessionId: config?.resume,
    earlierResults: [],
    nativeEnv: config?.env ?? {},
    protocolComplete: false,
    protocolFailed: false,
    authEvidence: false,
  };
}

export function interpretCodexLine(line: string, state: AgentProtocolState): string | undefined {
  const event = parseCodexLine(line);
  if (!isRecord(event)) return;
  switch (event.type) {
    case "thread.started":
      return captureThread(event, state);
    case "item.completed":
      return captureCompletedItem(event, state);
    case "turn.completed":
      state.protocolComplete = true;
      state.resultComplete = !state.protocolFailed;
      captureStreamTotal(event, state);
      return;
    case "turn.failed":
    case "error":
      return captureFailure(event, state);
    case "unparsed":
      return `[unparsed] ${asString(event.raw) ?? ""}`;
    default:
      return;
  }
}

export function assessCodexState(state: AgentProtocolState) {
  const succeeded =
    state.sessionId !== undefined &&
    state.identityFailure === undefined &&
    state.protocolComplete &&
    !state.protocolFailed &&
    state.result !== undefined;
  const context = readCodexContext(state.sessionId, state.streamTotalTokens, state.nativeEnv);
  return {
    succeeded,
    sessionId: state.sessionId,
    result: state.result,
    error:
      state.identityFailure ??
      (succeeded ? undefined : state.failure) ??
      (state.sessionId === undefined &&
      (state.protocolComplete || state.expectedSessionId !== undefined)
        ? "Codex reported no native session identity in the selected native configuration."
        : undefined),
    authEvidence: state.authEvidence,
    contextTokens: context.contextTokens ?? undefined,
    contextCompacted: context.compacted,
    contextTokensError: context.error,
  };
}

// The `turn.completed` usage is the thread's cumulative total, not its context occupancy. It serves
// only to pin the rollout file to this run; `codex-rollout.ts` reads the occupancy itself. Codex
// counts cached input inside `input_tokens`, so adding `cached_input_tokens` would double it.
function captureStreamTotal(event: Record<string, unknown>, state: AgentProtocolState): void {
  const usage = event.usage;
  if (!isRecord(usage)) return;
  const total = asCount(usage.input_tokens) + asCount(usage.output_tokens);
  if (total > 0) state.streamTotalTokens = total;
}

function parseCodexLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return { type: "unparsed", raw: line };
  }
}

function captureThread(event: Record<string, unknown>, state: AgentProtocolState): string {
  const id = asString(event.thread_id);
  captureNativeSession(state, id, "Codex");
  return `[init] session ${id ?? "?"}`;
}

function captureCompletedItem(
  event: Record<string, unknown>,
  state: AgentProtocolState,
): string | undefined {
  const item = event.item;
  if (!isRecord(item)) return;
  if (item.type === "agent_message") {
    const text = asString(item.text);
    if (text !== undefined && text !== "") {
      state.result = text;
      state.resultComplete = false;
    }
    return text;
  }
  if (item.type !== "error") return;
  const message = extractMessage(item);
  if (message === undefined) return;
  recordFailure(message, state);
  return `[error] ${message}`;
}

function captureFailure(
  event: Record<string, unknown>,
  state: AgentProtocolState,
): string | undefined {
  const message = extractMessage(event);
  state.protocolFailed = true;
  if (message === undefined) return;
  recordFailure(message, state);
  return `[error] ${message}`;
}

function recordFailure(message: string, state: AgentProtocolState): void {
  state.protocolFailed = true;
  state.failure = message;
  if (isCodexAuthenticationMessage(message)) state.authEvidence = true;
}

function extractMessage(value: Record<string, unknown>): string | undefined {
  const direct = asString(value.message);
  if (direct !== undefined) return direct;
  const error = value.error;
  if (typeof error === "string") return error;
  if (!isRecord(error)) return;
  return asString(error.message);
}

function isCodexAuthenticationMessage(message: string): boolean {
  const normalized = message.trim();
  return (
    /^(?:error:\s*)?(?:you are |user is )?not logged in\b/i.test(normalized) ||
    /^(?:error:\s*)?your access token could not be refreshed\b/i.test(normalized) ||
    /^(?:error:\s*)?.*\brun [`']?codex login[`']?\b/i.test(normalized)
  );
}

function missingCodexOutcome(state: AgentProtocolState): string {
  if (!state.protocolComplete) return "Codex stream ended before turn.completed.";
  return "Codex turn completed without a final agent message.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
