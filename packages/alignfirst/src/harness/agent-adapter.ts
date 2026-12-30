import type { RunRole } from "../code/run-role.js";
import type { UsageLimit } from "../code/usage-limit.js";

export interface AgentAdapter {
  buildArgs(config: RunConfig): string[];
  createState(config: RunConfig): AgentProtocolState;
  interpretLine(line: string, state: AgentProtocolState): string | undefined;
  assess(state: AgentProtocolState): AgentAssessment;
  isAuthenticationError(message: string): boolean;
  failureMessage?(state: AgentProtocolState): string;
  // Builds the child's stdin from the prompt. Absent: the prompt is sent as is.
  formatInput?(config: RunConfig): string;
  // Absent: the runner writes the prompt to stdin and closes it. Present: stdin stays open and
  // the adapter drives it.
  drive?(config: RunConfig, state: AgentProtocolState): AgentDrive;
}

export interface RunConfig {
  role: RunRole;
  // The command to spawn, from the description of the harness.
  executable: string;
  prompt: string;
  // Absent: the run keeps no transcript and seals nothing.
  sessionFilePath?: string;
  nativeContext?: string;
  authenticationFailure: AuthenticationFailure;
  cwd: string;
  resume?: string;
  quiet?: boolean;
  executableModel: string | undefined;
  effort: string | undefined;
  skipPermissions: boolean;
  // As few tools as the harness reliably allows: see `launch.restrictedTools` of its description.
  restrictTools?: boolean;
  // Aborting kills the agent's process group; the run then fails.
  signal?: AbortSignal;
  // The caller handles the termination signals of its process, and stops the run through `signal`.
  // Absent: the run handles them, and exits the process once it has sealed its session.
  callerHandlesSignals?: boolean;
  // Writable directories besides the working directory, e.g. the project's companion.
  additionalDirectories: readonly string[];
  // Finalized by profile resolution; discovery, state and spawn share this exact object.
  env: NodeJS.ProcessEnv;
}

// The result of a run that ends with `auth_required`.
export interface AuthenticationFailure {
  // Also printed as the run's diagnostic.
  instructions: string;
  // Introduces the agent's own error, which follows the instructions in the Result block.
  errorLabel: string;
}

export interface AgentProtocolState {
  sessionId?: string;
  result?: string;
  // A response boundary, independent of run settlement; excludes partial/tool commentary.
  resultComplete?: boolean;
  // Completed responses superseded by a later one, oldest first. The Result block keeps them all.
  earlierResults: string[];
  failure?: string;
  protocolComplete: boolean;
  protocolFailed: boolean;
  authEvidence: boolean;
  // The adapter recognized that a usage limit refuses the account.
  usageLimit?: UsageLimit;
  // Context-window occupancy reported by the newest model response seen so far. Each adapter
  // overwrites it, so the last write is the run's final context size.
  contextTokens?: number;
  // Highest occupancy seen during the run. Above the final figure, it means the agent compacted
  // the conversation.
  peakContextTokens?: number;
  // Explicit adapter evidence takes precedence over the legacy peak-decrease heuristic.
  contextCompacted?: boolean;
  contextTokensError?: string;
  expectedSessionId?: string;
  identityFailure?: string;
}

export interface AgentAssessment {
  succeeded: boolean;
  sessionId?: string;
  result?: string;
  error?: string;
  authEvidence: boolean;
  usageLimit?: UsageLimit;
  contextTokens?: number;
  contextCompacted?: boolean;
  contextTokensError?: string;
}

export interface AgentDrive {
  // Written to stdin when the agent starts.
  opening: string;
  // Called after each interpreted stdout line.
  next(): AgentInput | undefined;
}

export interface AgentInput {
  write?: string;
  // Closes stdin after the write.
  end?: boolean;
}

export function captureNativeSession(state: AgentProtocolState, id: unknown, agent: string): void {
  if (typeof id !== "string" || id.trim() === "") {
    state.identityFailure ??= `${agent} stream reported no native session identity.`;
    return;
  }
  const expected = state.expectedSessionId ?? state.sessionId;
  if (expected !== undefined && id !== expected) {
    state.identityFailure ??= `${agent} resumed/native session identity changed; the conversation may be unavailable in the selected native configuration. Start a new session or select the correct profile.`;
    return;
  }
  state.sessionId = id;
}

// Occupancy only falls when the agent compacts the conversation, so a peak above the final figure
// is the compaction itself.
export function isCompacted(state: AgentProtocolState): boolean {
  if (state.contextCompacted !== undefined) return state.contextCompacted;
  const { contextTokens, peakContextTokens } = state;
  if (contextTokens === undefined || peakContextTokens === undefined) return false;
  return peakContextTokens > contextTokens;
}
