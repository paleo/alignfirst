import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import type { Writable } from "node:stream";

import {
  ASSISTANT_HARNESS_VARIABLE,
  LEGACY_ASSISTANT_HARNESS_VARIABLE,
  ROLE_VARIABLES,
} from "../assistant/harness-variables.js";
import type { Output } from "../context.js";
import { externalProcessBaseline } from "../launcher-env.js";
import { HARNESS_ENVIRONMENTS } from "./harness-environment.js";
import type { RunRole } from "./run-role.js";
import {
  appendTranscript,
  applyCompletion,
  type CompletionUpdate,
  formatResults,
} from "./session-file.js";
import { quoteUsageLimit, type UsageLimit } from "./usage-limit.js";

// Exceeds a Pi child's shutdown: its extensions give their jobs five seconds, then reap them.
const TERMINATION_GRACE_MS = 10_000;
const TERMINATION_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
// In its own process group, the agent receives no terminal signal: Ctrl+C reaches only this
// process, which stops the agent with `SIGTERM`. Pi's headless mode does not handle `SIGINT`.
const DETACH_AGENT = process.platform !== "win32";
const FORCE_QUIT_NOTE = `Waiting up to ${TERMINATION_GRACE_MS / 1000} s for the agent to stop… Press Ctrl+C again to force quit.\n`;

// Every harness's session identity, and the assistant's harness request: the agent starts its own
// session, so it inherits none of them.
const SESSION_IDENTITY_VARIABLES = [
  ...Object.values(HARNESS_ENVIRONMENTS).flatMap(
    ({ markers, sessionIdVariable, sessionVariables }) => [
      ...markers.map((marker) => marker.name),
      sessionIdVariable,
      ...sessionVariables,
    ],
  ),
  ASSISTANT_HARNESS_VARIABLE,
  LEGACY_ASSISTANT_HARNESS_VARIABLE, // compat(aligndev): remove in v1
];

export interface RunConfig {
  role: RunRole;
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
  // As few tools as the harness reliably allows. Claude Code and Pi run without tools;
  // Codex, Antigravity and Grok Build keep some.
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

export interface RunResult {
  status: "succeeded" | "failed";
  exitReason: RunExitReason;
  // The reset that the harness announced for the usage limit of an `exitReason: usage_limit`.
  limitResetsAt: string | null;
  authRequired: boolean;
  sessionId: string | null;
  result: string;
}

export type RunExitReason = Exclude<CompletionUpdate["exitReason"], "terminated">;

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
  // The harness reported, as data, that a usage limit refuses the account.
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
  // Codex only: the cumulative thread total from `turn.completed`, used to pin the rollout file to
  // this run. It is not an occupancy.
  streamTotalTokens?: number;
  expectedSessionId?: string;
  identityFailure?: string;
  nativeEnv?: NodeJS.ProcessEnv;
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
  // The run used all its wake turns while its background jobs still held work.
  wakeCapped?: boolean;
}

export interface AgentAdapter {
  executable: string;
  // Set for every run, over the caller's environment.
  env?: Readonly<Record<string, string>>;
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

export type SpawnAgentProcess = (
  command: string,
  args: readonly string[],
  options: AgentSpawnOptions,
) => ChildProcess;

export interface AgentSpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ["pipe", "pipe", "pipe"];
  detached: boolean;
}

export async function runAgent(
  config: RunConfig,
  adapter: AgentAdapter,
  out: Output,
  spawnProcess: SpawnAgentProcess = spawnDirectChild,
): Promise<RunResult> {
  const state = adapter.createState(config);
  const outcome = await spawnAgent(config, adapter, state, out, spawnProcess);
  const assessment = adapter.assess(state);
  const failed = outcome.exitCode !== 0 || !assessment.succeeded;
  // Authentication evidence matters only when the run failed. Claude can recover after retrying
  // a 401, so evidence from a successful run must not produce an auth_required result.
  const authRequired =
    failed && (assessment.authEvidence || adapter.isAuthenticationError(outcome.stderr));
  const result = authRequired
    ? authenticationResult(config, assessment.error ?? nonblank(outcome.stderr))
    : selectResult(config, adapter, state, assessment, outcome, failed);
  // Durable identity belongs to the requested conversation, even when native validation fails.
  const sessionId = config.resume ?? assessment.sessionId ?? null;
  const usageLimit = failed && !authRequired ? findUsageLimit(assessment, outcome) : undefined;
  const failure = authRequired
    ? "auth_required"
    : usageLimit === undefined
      ? "error"
      : "usage_limit";
  const exitReason = failed ? failure : assessment.wakeCapped === true ? "wake_cap" : "completed";
  const limitResetsAt = usageLimit?.resetsAt?.toISOString() ?? null;
  if (config.sessionFilePath !== undefined) {
    applyCompletion(config.sessionFilePath, {
      status: failed ? "failed" : "succeeded",
      endedAt: new Date().toISOString(),
      exitReason,
      limitResetsAt,
      sessionId,
      result: formatResults(state.earlierResults, result),
      contextTokens: assessment.contextTokens ?? null,
      contextCompacted: assessment.contextCompacted ?? false,
      contextTokensError: assessment.contextTokensError ?? null,
    });
  }
  return {
    status: failed ? "failed" : "succeeded",
    exitReason,
    limitResetsAt,
    authRequired,
    sessionId,
    result,
  };
}

function spawnDirectChild(
  command: string,
  args: readonly string[],
  options: AgentSpawnOptions,
): ChildProcess {
  return spawn(command, args, options);
}

interface ProcessOutcome {
  exitCode: number | null;
  stderr: string;
}

// The evidence of the adapter, else the wording of the error. As for an authentication failure, it
// matters only when the run failed: a refused subagent does not fail its run.
function findUsageLimit(
  assessment: AgentAssessment,
  outcome: ProcessOutcome,
): UsageLimit | undefined {
  if (assessment.usageLimit !== undefined) return assessment.usageLimit;
  const error = assessment.error ?? nonblank(outcome.stderr);
  return error !== undefined && quoteUsageLimit(error) !== undefined ? {} : undefined;
}

function authenticationResult(config: RunConfig, detail: string | undefined): string {
  const { instructions, errorLabel } = config.authenticationFailure;
  const reason = detail === undefined ? undefined : nonblank(detail);
  return reason === undefined ? instructions : `${instructions}\n\n${errorLabel}\n\n${reason}`;
}

function selectResult(
  config: RunConfig,
  adapter: AgentAdapter,
  state: AgentProtocolState,
  assessment: AgentAssessment,
  outcome: ProcessOutcome,
  failed: boolean,
): string {
  if (!failed && assessment.result !== undefined) return assessment.result;
  const result =
    assessment.error ??
    nonblank(outcome.stderr) ??
    (!assessment.succeeded ? adapter.failureMessage?.(state) : undefined) ??
    `${adapter.executable} exited with code ${outcome.exitCode ?? "unknown"}`;
  return failed && config.nativeContext !== undefined
    ? `${config.nativeContext}: ${result}`
    : result;
}

function spawnAgent(
  config: RunConfig,
  adapter: AgentAdapter,
  state: AgentProtocolState,
  out: Output,
  spawnProcess: SpawnAgentProcess,
): Promise<ProcessOutcome> {
  const child = spawnProcess(adapter.executable, adapter.buildArgs(config), {
    cwd: config.cwd,
    env: config.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: DETACH_AGENT,
  });
  const agent = controlAgent(child);
  const guard = guardChildLifecycle(child, agent, config, state);
  const drive = adapter.drive?.(config, state);
  let buffer = "";
  let stderr = "";
  let inputError: Error | undefined;
  let identityStopTimer: NodeJS.Timeout | undefined;
  // A changed or missing identity is permanent: the rest of the run would work in another
  // conversation.
  const interpretLine = (line: string) => {
    emitLine(config, adapter, line, state, out);
    if (drive !== undefined) sendInput(child.stdin, drive.next());
    if (state.identityFailure !== undefined && identityStopTimer === undefined) {
      identityStopTimer = stopAgent(agent);
    }
  };
  child.stdout?.setEncoding("utf-8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    buffer = drainLines(buffer, interpretLine);
  });
  child.stderr?.setEncoding("utf-8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    let settled = false;
    // Once a termination signal has arrived, the termination handler alone seals the session.
    const finish = (outcome: ProcessOutcome) => {
      if (settled || guard.isTerminating()) return;
      settled = true;
      clearTimeout(identityStopTimer);
      config.signal?.removeEventListener("abort", agent.killGroup);
      guard.release();
      resolve(outcome);
    };
    config.signal?.addEventListener("abort", agent.killGroup, { once: true });
    if (config.signal?.aborted === true) agent.killGroup();
    child.on("close", (code) => {
      if (buffer.trim() !== "") emitLine(config, adapter, buffer, state, out);
      finish({
        exitCode: inputError === undefined ? code : 1,
        stderr:
          inputError === undefined
            ? stderr
            : `${stderr}\nCould not send prompt: ${inputError.message}`,
      });
    });
    child.on("error", (err) => finish({ exitCode: 1, stderr: err.message }));
    child.stdin?.on("error", (error: Error) => {
      inputError = error;
      agent.stop();
    });
    if (drive === undefined)
      child.stdin?.end(adapter.formatInput?.(config) ?? config.prompt, "utf8");
    else child.stdin?.write(drive.opening, "utf8");
  });
}

// An input that comes once stdin has ended is ignored.
function sendInput(stdin: Writable | null, input: AgentInput | undefined): void {
  if (input === undefined || !stdin?.writable) return;
  if (input.write !== undefined) stdin.write(input.write, "utf8");
  if (input.end === true) stdin.end();
}

function emitLine(
  config: RunConfig,
  adapter: AgentAdapter,
  line: string,
  state: AgentProtocolState,
  out: Output,
): void {
  const rendered = adapter.interpretLine(line, state);
  if (rendered === undefined) return;
  if (config.sessionFilePath !== undefined) {
    appendTranscript(config.sessionFilePath, `${rendered}\n`);
  }
  if (config.quiet !== true) out.write(`${rendered}\n`);
}

function drainLines(buffer: string, onLine: (line: string) => void): string {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (line.trim() !== "") onLine(line);
  }
  return rest;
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

export function buildAgentEnv(
  baseEnv: NodeJS.ProcessEnv,
  unset: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
  required: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const inherited = externalProcessBaseline(baseEnv);
  for (const name of unset) delete inherited[name];
  const env = { ...inherited, ...overrides };
  for (const name of SESSION_IDENTITY_VARIABLES) delete env[name];
  // Only the required layer gives the child its role.
  for (const name of ROLE_VARIABLES) delete env[name];
  return { ...env, ...required };
}

// The agent receives one `SIGTERM` per run, whatever requests the stop: Pi exits at once on a
// second one, before its extensions have stopped their jobs.
interface AgentControl {
  stop(): void;
  killGroup(): void;
}

// A process group ID can be reused once the group is empty. The group is killed when the agent
// exits during a stop, while the ID still belongs to it, and never signaled after another exit.
function controlAgent(child: ChildProcess): AgentControl {
  let stopping = false;
  child.once("exit", () => {
    if (stopping) killAgentGroup(child);
  });
  return {
    stop() {
      if (stopping) return;
      stopping = true;
      signalChild(child, "SIGTERM");
    },
    killGroup() {
      if (isRunning(child)) killAgentGroup(child);
    },
  };
}

interface TerminationGuard {
  isTerminating(): boolean;
  release(): void;
}

// On the first signal, stops the agent, then seals the session once the agent's output has closed
// or the grace has expired, so its shutdown output lands in the running file. Repeated signals are
// ignored, except `SIGINT`: a second Ctrl+C force-quits by killing the agent's group at once.
function guardChildLifecycle(
  child: ChildProcess,
  agent: AgentControl,
  { sessionFilePath, callerHandlesSignals }: RunConfig,
  state: AgentProtocolState,
): TerminationGuard {
  const signals = callerHandlesSignals === true ? [] : TERMINATION_SIGNALS;
  // Set by the first signal.
  let sealAndExit: (() => void) | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    if (sealAndExit !== undefined) {
      if (signal === "SIGINT") sealAndExit();
      return;
    }
    sealAndExit = () => {
      release();
      agent.killGroup();
      if (sessionFilePath !== undefined) sealTerminated(sessionFilePath, signal, state);
      process.exit(128 + constants.signals[signal]);
    };
    ignoreOutputErrors();
    if (signal === "SIGINT") process.stderr.write(FORCE_QUIT_NOTE);
    agent.stop();
    // `close` follows the last output line of every process holding the agent's pipes.
    child.once("close", sealAndExit);
    setTimeout(sealAndExit, TERMINATION_GRACE_MS);
  };
  const release = () => {
    for (const signal of signals) process.off(signal, onSignal);
    process.off("exit", agent.killGroup);
  };
  for (const signal of signals) process.on(signal, onSignal);
  // Covers an exit that bypasses the signal handler.
  process.on("exit", agent.killGroup);
  return { isTerminating: () => sealAndExit !== undefined, release };
}

function sealTerminated(
  sessionFilePath: string,
  signal: NodeJS.Signals,
  state: AgentProtocolState,
): void {
  try {
    applyCompletion(sessionFilePath, buildTerminationUpdate(signal, state, new Date()));
  } catch {
    // Session sealing is best-effort when the file is missing or malformed.
  }
}

// A closed reader or a hung-up terminal must not interrupt the cleanup and the sealing.
function ignoreOutputErrors(): void {
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
}

// Asks the agent to stop, then force-kills its process group after the grace period. Clear the
// returned timer once the agent has closed.
function stopAgent(agent: AgentControl): NodeJS.Timeout {
  agent.stop();
  return setTimeout(() => agent.killGroup(), TERMINATION_GRACE_MS);
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!isRunning(child)) return;
  try {
    child.kill(signal);
  } catch {
    // The child exited between the liveness check and the signal.
  }
}

function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

// Also kills what remains of the group after the agent exits: descendants it left in its group.
function killAgentGroup(child: ChildProcess): void {
  if (!DETACH_AGENT || child.pid === undefined) {
    signalChild(child, "SIGKILL");
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already empty.
  }
}

export function buildTerminationUpdate(
  signal: NodeJS.Signals,
  state: AgentProtocolState,
  now: Date,
): CompletionUpdate {
  return {
    status: "failed",
    endedAt: now.toISOString(),
    exitReason: "terminated",
    sessionId: state.expectedSessionId ?? state.sessionId ?? null,
    result: formatResults(
      state.resultComplete === true && state.result !== undefined
        ? [...state.earlierResults, state.result]
        : state.earlierResults,
      `Terminated by ${signal} before completion.`,
    ),
    contextTokens: state.contextTokens ?? null,
    contextCompacted: isCompacted(state),
    contextTokensError: state.contextTokensError ?? null,
  };
}

// Occupancy only falls when the agent compacts the conversation, so a peak above the final figure
// is the compaction itself.
export function isCompacted(state: AgentProtocolState): boolean {
  if (state.contextCompacted !== undefined) return state.contextCompacted;
  const { contextTokens, peakContextTokens } = state;
  if (contextTokens === undefined || peakContextTokens === undefined) return false;
  return peakContextTokens > contextTokens;
}

function nonblank(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}
