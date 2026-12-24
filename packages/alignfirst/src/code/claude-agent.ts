import { asString, isRecord, parseEventLine, renderMessageContent } from "./message-stream.js";
import { captureNativeSession, isCompacted } from "./run-agent.js";
import type { AgentAdapter, AgentProtocolState, RunConfig } from "./run-agent.js";

// After the agent's turn, `claude -p` waits for its background work, but stops it after 10 minutes
// of idle waiting by default. `0` waits until the work ends.
const CLAUDE_ENV = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" };
const WITHOUT_HOOKS = JSON.stringify({ disableAllHooks: true });
// A later time has no ISO text of four-digit year, which the records and the store hold.
const LATEST_RESET_MS = Date.UTC(9999, 11, 31);

export function createClaudeAdapter(): AgentAdapter {
  return {
    executable: "claude",
    env: CLAUDE_ENV,
    buildArgs: buildClaudeArgs,
    createState: createClaudeState,
    interpretLine: interpretClaudeLine,
    assess: assessClaudeState,
    isAuthenticationError: () => false,
  };
}

export function buildClaudeArgs(config: RunConfig): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (config.skipPermissions) {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--permission-mode", "auto");
  }
  // `--tools` is variadic: an option must follow it. `disableAllHooks` there stops the hooks of the
  // user, the project and the plugins, and keeps the login and provider settings. Nothing resumes a
  // run without tools, so it keeps no native session.
  if (config.restrictTools === true) {
    args.push("--tools", "", "--strict-mcp-config", "--settings", WITHOUT_HOOKS);
    args.push("--no-session-persistence");
  }
  // `--add-dir` is variadic: only options may follow it. The prompt goes through stdin.
  for (const dir of config.additionalDirectories) args.push("--add-dir", dir);
  if (config.resume !== undefined) args.push("--resume", config.resume);
  if (config.executableModel !== undefined) args.push("--model", config.executableModel);
  if (config.effort !== undefined) args.push("--effort", config.effort);
  return args;
}

export function createClaudeState(config?: RunConfig): AgentProtocolState {
  return {
    expectedSessionId: config?.resume,
    earlierResults: [],
    protocolComplete: false,
    protocolFailed: false,
    authEvidence: false,
  };
}

export function interpretClaudeLine(line: string, state: AgentProtocolState): string | undefined {
  const event = parseEventLine(line);
  if (!isRecord(event)) return;
  captureSessionId(event, state);
  if (event.error === "authentication_failed") state.authEvidence = true;
  switch (event.type) {
    case "system":
      return event.subtype === "init" ? `[init] session ${asString(event.session_id)}` : undefined;
    case "assistant":
      captureContextTokens(event, state);
      return renderMessageContent(event);
    case "user":
      return renderMessageContent(event);
    case "rate_limit_event":
      captureRateLimit(event.rate_limit_info, state);
      return;
    case "result":
      state.protocolComplete = true;
      state.protocolFailed = event.is_error === true;
      captureResult(asString(event.result), state);
      return;
    case "unparsed":
      return asString(event.raw);
    default:
      return;
  }
}

export function assessClaudeState(state: AgentProtocolState) {
  return {
    succeeded:
      state.sessionId !== undefined &&
      state.identityFailure === undefined &&
      state.protocolComplete &&
      !state.protocolFailed &&
      state.result !== undefined,
    sessionId: state.sessionId,
    result: state.result,
    error:
      state.identityFailure ??
      state.failure ??
      (state.sessionId === undefined &&
      (state.protocolComplete || state.expectedSessionId !== undefined)
        ? "Claude reported no native session identity in the selected native configuration."
        : undefined),
    authEvidence: state.authEvidence,
    usageLimit: state.usageLimit,
    contextTokens: state.contextTokens,
    contextCompacted: isCompacted(state),
  };
}

// Claude Code reports the state of the account's limits after each request, with `resetsAt` in
// epoch seconds. The newest event stands: a later request may pass, such as that of another model.
// A live stream gave the event with the status `allowed`. The `rejected` form comes from the
// transcript that Claude Code kept of a refused request: no refused stream was captured.
function captureRateLimit(info: unknown, state: AgentProtocolState): void {
  if (!isRecord(info) || info.status !== "rejected") {
    state.usageLimit = undefined;
    return;
  }
  const { resetsAt } = info;
  const at = typeof resetsAt === "number" ? resetsAt * 1000 : Number.NaN;
  state.usageLimit = at > 0 && at <= LATEST_RESET_MS ? { resetsAt: new Date(at) } : {};
}

// Background turns each close with a result. Keep superseded responses; empty turns erase none.
function captureResult(result: string | undefined, state: AgentProtocolState): void {
  if (state.protocolFailed) state.failure = result;
  if (result === "" || result === undefined) return;
  if (state.result !== undefined) state.earlierResults.push(state.result);
  state.result = result;
  state.resultComplete = !state.protocolFailed;
}

// What the newest assistant response holds in the context window. Claude reports cache reads and
// writes beside `input_tokens`, so the occupancy is their sum plus the response itself. A subagent
// message carries `parent_tool_use_id` and measures its own context, not the main conversation's.
function captureContextTokens(event: Record<string, unknown>, state: AgentProtocolState): void {
  if (event.parent_tool_use_id != null) return;
  const message = event.message;
  if (!isRecord(message) || !isRecord(message.usage)) return;
  const usage = message.usage;
  const total =
    asCount(usage.input_tokens) +
    asCount(usage.cache_creation_input_tokens) +
    asCount(usage.cache_read_input_tokens) +
    asCount(usage.output_tokens);
  if (total === 0) return;
  state.contextTokens = total;
  state.peakContextTokens = Math.max(state.peakContextTokens ?? 0, total);
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function captureSessionId(event: Record<string, unknown>, state: AgentProtocolState): void {
  if (event.session_id !== undefined || (event.type === "system" && event.subtype === "init")) {
    captureNativeSession(state, event.session_id, "Claude");
  }
}
