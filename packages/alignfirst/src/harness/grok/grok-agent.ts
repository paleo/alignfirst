import { asString, isRecord } from "../../json-value.js";
import {
  type AgentAdapter,
  type AgentAssessment,
  type AgentProtocolState,
  captureNativeSession,
  type RunConfig,
} from "../agent-adapter.js";
import { parseEventLine, renderMessageContent } from "../message-stream.js";

const DENIED_TOOLS = ["Bash", "Read", "Edit", "Write", "Grep", "WebFetch", "MCPTool"];
const AUTHENTICATION_PREFIX = /^(?:Error: )?Not signed in\b/;
const MISSING_IDENTITY =
  "Grok Build reported no native session identity in the selected native configuration.";

export function createGrokAdapter(): AgentAdapter {
  return {
    buildArgs: buildGrokArgs,
    createState: createGrokState,
    interpretLine: interpretGrokLine,
    assess: assessGrokState,
    isAuthenticationError: isGrokAuthenticationError,
    failureMessage: missingGrokOutcome,
  };
}

function buildGrokArgs(config: RunConfig): string[] {
  const args = [
    "-p",
    "--verbatim",
    "--output-format",
    "streaming-messages-json",
    // Raises the idle wait for background work from ten minutes to a year.
    "--background-wait-timeout",
    "31536000",
  ];
  if (config.restrictTools === true) {
    args.push("--permission-mode", "auto", "--no-subagents", "--disable-web-search", "--no-memory");
    for (const tool of DENIED_TOOLS) args.push("--deny", tool);
  } else if (config.skipPermissions) {
    args.push("--always-approve");
  } else {
    args.push("--permission-mode", "auto");
  }
  if (config.resume !== undefined) {
    args.push("--resume", config.resume);
  } else {
    for (const dir of config.additionalDirectories) args.push("--add-dir", dir);
  }
  if (config.executableModel !== undefined) args.push("--model", config.executableModel);
  if (config.effort !== undefined) args.push("--effort", config.effort);
  return args;
}

function createGrokState(config: RunConfig): AgentProtocolState {
  return {
    expectedSessionId: config.resume,
    earlierResults: [],
    protocolComplete: false,
    protocolFailed: false,
    authEvidence: false,
    contextTokensError: "Grok Build reports cumulative usage, not context occupancy.",
  };
}

function interpretGrokLine(line: string, state: AgentProtocolState): string | undefined {
  const event = parseEventLine(line);
  if (!isRecord(event)) return;
  const id = asString(event.session_id);
  // A failed start emits empty IDs in both init and result; keep its actual failure.
  if (id !== undefined && id.trim() !== "") captureNativeSession(state, id, "Grok Build");
  switch (event.type) {
    case "system":
      return event.subtype === "init" ? `[init] session ${id ?? ""}` : undefined;
    case "assistant":
    case "user":
      return renderMessageContent(event);
    case "result":
      captureGrokResult(event, state);
      return;
    default:
      return;
  }
}

function captureGrokResult(event: Record<string, unknown>, state: AgentProtocolState): void {
  if (state.protocolComplete) return;
  state.protocolComplete = true;
  if (event.is_error === false) {
    const response = asString(event.result);
    if (response === undefined || response.trim() === "") return;
    state.result = response;
    state.resultComplete = true;
    return;
  }
  state.protocolFailed = true;
  if (!Array.isArray(event.errors)) return;
  const errors = event.errors.filter((error): error is string => typeof error === "string");
  state.authEvidence = errors.some((error) => AUTHENTICATION_PREFIX.test(error));
  const failure = errors.join("\n");
  if (failure.trim() !== "") state.failure = failure;
}

function assessGrokState(state: AgentProtocolState): AgentAssessment {
  return {
    succeeded:
      state.sessionId !== undefined &&
      state.identityFailure === undefined &&
      state.protocolComplete &&
      !state.protocolFailed &&
      state.resultComplete === true,
    sessionId: state.sessionId,
    result: state.result,
    error:
      state.identityFailure ??
      state.failure ??
      (state.sessionId === undefined && state.protocolComplete ? MISSING_IDENTITY : undefined),
    authEvidence: state.authEvidence,
    contextTokensError: state.contextTokensError,
  };
}

function isGrokAuthenticationError(message: string): boolean {
  return message.split("\n").some((line) => AUTHENTICATION_PREFIX.test(line));
}

function missingGrokOutcome(state: AgentProtocolState): string {
  if (!state.protocolComplete) {
    if (state.sessionId === undefined && state.expectedSessionId !== undefined)
      return MISSING_IDENTITY;
    return "Grok Build stream ended before its result.";
  }
  if (state.protocolFailed) return "Grok Build reported a failed run without an error message.";
  return "Grok Build completed without a response.";
}
