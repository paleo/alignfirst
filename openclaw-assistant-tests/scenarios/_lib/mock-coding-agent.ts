import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import type { CliMockEntry, ScenarioContext } from "@alignfirst/openclaw-test";
import {
  type CodingAgent,
  type CodingAgentEnvironment,
  readConfiguredAgent,
} from "../../scripts/coding-agent-settings.ts";
import { FIXTURE_PROJECT_PATHS } from "./project-fixtures.ts";

const CODING_PROTOCOL_RE =
  /^Run `(?:npx -y )?alignfirst guide (spec|plan|aad|description|review|merge)` and follow the protocol\./u;
const CODING_TICKET_RE = /^ Ticket ID = ([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\.(?:\s|$)/u;
const REQUEST_REFERENCE_RE = /^[\t ]*Request:[\t ]*`([^`\r\n]+)`/mu;
const REQUEST_PATH_RE = /^\.plans\/([^/]+)\/[A-Z][1-9]\d*-request\.md$/u;
const FIXTURE_CHECKS = ["test", "lint"] as const;

// The coding agent's completion result, written into the `alignfirst code` session file's
// `---- Result ----` block. A real coding agent's result describes the task it
// was actually given, so the mock derives it from the prompt (see
// `codingResultFor`) rather than returning one constant — a static result that
// names the wrong task on a follow-up delegation reads to a diligent agent as a
// failed run (result describes something else, no matching change), which then
// distrusts its own report and tries to re-do or "fix" the work.
//
// Each entry reads like a real successful coding outcome — no "this was a test"
// meta-commentary, which invited the reading agent to doubt the result.
const BOLD_BUTTON_RESULT =
  "Done. The export button is now bold — updated the component's font weight and verified it renders. Changes committed on the ticket branch.";
const TOOLTIP_RESULT =
  'Done. Added a "Exporter les données" tooltip to the export button — set the native `title` attribute and verified it shows on hover. Changes committed on the ticket branch.';
const GENERIC_CODING_RESULT =
  "Done. Implemented the requested change and verified it. Changes committed on the ticket branch.";

const BOLD_INTENT_RE = /\b(bold|gras|font[-\s]?weight)\b/i;
const TOOLTIP_INTENT_RE = /\b(tooltip|infobulle|title attribute|attribut title)\b/i;

// A verification delegation ("manually test the recent change…") answered with a
// coding result reads as a failed run: the agent distrusts it and re-delegates
// verification with escalating methods (dev server → curl → Playwright), never
// posting its completion report (A12 Slack, artifacts 2026-08-23T12-46-49). So
// verification prompts get a verification-shaped answer, like a real coding agent.
const BOLD_VERIFY_RESULT =
  "Verified. Started the dev server cleanly (no errors in the logs) and checked the home page: the export button renders bold. No regressions found.";
const TOOLTIP_VERIFY_RESULT =
  'Verified. Started the dev server cleanly (no errors in the logs) and checked the home page: the export button shows the "Exporter les données" tooltip on hover. No regressions found.';
const GENERIC_VERIFY_RESULT =
  "Verified. Started the dev server cleanly (no errors in the logs) and manually checked the change: it behaves as described. No regressions found.";
const LOG_REVIEW_RESULT =
  "Reviewed .data/logs/dev-server.log. No errors, warnings, or unusual behavior found.";

const VERIFICATION_REQUEST_RE =
  /^(?:(?:please|also|and|then|independently)\s+)*(?:(?:can|could|would) you\s+)?(?:manually\s+(?:test|verify|check)\b|(?:perform|complete|run)(?: [\w-]+){0,4} (?:verification|manual test)\b|exercise the (?:UI|interface)\b|(?:test|verify|check)\b.*\b(?:change|button|page|fix|feature|app|UI|interface)\b)/iu;
const LOG_SUBJECT_RE = /\b(?:logs?|journal)\b/iu;
const LOG_REVIEW_INTENT_RE =
  /\b(?:inspect|review|check|read|analy[sz]e)\b[\s\S]{0,160}\b(?:logs?|journal)\b|\b(?:logs?|journal)\b[\s\S]{0,160}\b(?:errors?|warnings?|unusual)\b/iu;
const PUSH_REQUEST_RE =
  /(?:^|[;:,]\s*)(?:(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:push|poussez?|publiez?)\b[^.!?\n]{0,160}\b(?:branch|branche|commit|changes?|origin|upstream)\b|(?:please\s+)?publish\b[^.!?\n]{0,160}\b(?:branch|commit|changes?|origin|upstream)\b|run\s+`?git\s+push\b|commit\b[^.!?\n]{0,120}\b(?:and|then|\+)\s*,?\s*(?:push|publish)\b)/iu;
const PUSH_PROHIBITION_RE =
  /\b(?:do\s+not|don't|never|without)\s+(?:(?:run|a|any|git)\s+|`)*(?:push|publish)(?:ing)?\b/iu;
const PUSH_REFERENCE_RE =
  /\b(?:explain|describe|documentation|docs?|example|mentions?|says?|after\s+(?:approval|confirmation)|until\s+(?:approved|confirmed))\b/iu;

// Pick the result that matches the task described in the coding-protocol prompt,
// mirroring how a real coding agent reports the change it actually made. Tooltip
// is checked first: a follow-up tooltip task still names the export button (which
// was bolded earlier), so a naive bold check would win on both.
function codingResultFor(prompt: string): string {
  if (TOOLTIP_INTENT_RE.test(prompt)) return TOOLTIP_RESULT;
  if (BOLD_INTENT_RE.test(prompt)) return BOLD_BUTTON_RESULT;
  return GENERIC_CODING_RESULT;
}

function verificationResultFor(prompt: string): string {
  if (TOOLTIP_INTENT_RE.test(prompt)) return TOOLTIP_VERIFY_RESULT;
  if (BOLD_INTENT_RE.test(prompt)) return BOLD_VERIFY_RESULT;
  return GENERIC_VERIFY_RESULT;
}

const WORKTREE_INTENT_RE = /\b(workspace|worktree|local env|local environment|new environment)\b/i;
const WORKTREE_LIST_INTENT_RE =
  /\b(list (the )?(registered )?(workspace|worktree)|enumerate (workspace|worktree)|workspace list)\b/i;
const WORKTREE_ATTACH_INTENT_RE = /\b(attach .*existing.*branch|use existing branch)\b/i;
// Branch is `{TICKET_ID}/{1-3-words}` — the suffix is a short free-form
// description the agent derives, not a fixed work-type vocabulary. Accept any
// slug (kebab or snake, any case), so the mock recognizes whatever the agent
// picked.
const BRANCH_TOKEN_RE = /\b((?:[a-zA-Z]+-)?\d+)\/([a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*)\b/;
const FIXTURE_PROJECT_RE = /\b(?:nimbus|lumen|orion)\b/i;

/**
 * Context-window occupancy all three mocks end on, so `alignfirst code` records the same
 * `contextTokens:` whichever coding agent is selected. The recorded value is the newest response's
 * occupancy, never a sum across the run: the Claude stream reports a smaller figure on its earlier
 * turn, and the Codex mock reports {@link MOCK_CODEX_STREAM_TOTAL} as the run's cumulative total.
 */
export const MOCK_CONTEXT_TOKENS = 128_000;

/**
 * Cumulative thread total the mocked `codex exec --json` stream ends on, which is all that stream
 * reports. It sits far above {@link MOCK_CONTEXT_TOKENS} on purpose: a run that recorded this
 * figure as its occupancy would trip the delegation guide's threshold on every Codex run.
 */
export const MOCK_CODEX_STREAM_TOTAL = 512_000;

/**
 * Where the mocked Codex writes its thread rollout. `codex` is the mock shim in the gateway, so no
 * real Codex reads this; the gateway sets `CODEX_HOME` to the same path, on the IPC volume both
 * containers mount, which is how `alignfirst code` finds the occupancy the stream does not carry.
 * It stays out of the projects directory, which project discovery walks.
 */
const MOCK_CODEX_HOME = "/var/run/openclaw-test-ipc/codex-home";

// Claude reports cache reads and writes beside `input_tokens`, so occupancy is their sum plus the
// response itself: 8 + 2_000 + 125_000 + 992.
function buildClaudeStreamResponse(sessionId: string, result: string): string {
  const events: unknown[] = [
    { type: "system", subtype: "init", session_id: sessionId },
    {
      type: "assistant",
      message: {
        content: [{ type: "text", text: "Working on it…" }],
        usage: { input_tokens: 8, cache_read_input_tokens: 40_000, output_tokens: 100 },
      },
    },
    {
      type: "assistant",
      message: {
        content: [{ type: "text", text: result }],
        usage: {
          input_tokens: 8,
          cache_creation_input_tokens: 2_000,
          cache_read_input_tokens: 125_000,
          output_tokens: 992,
        },
      },
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result,
      session_id: sessionId,
      total_cost_usd: 0,
      duration_ms: 0,
      num_turns: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  ];
  return `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;
}

// Every alias `alignfirst code` advertises resolves here: an agent that picks `--model astra` for a
// light task otherwise gets "the bundled catalog contains no matching model" (A12 Slack,
// 2026-09-11T15-30-11).
const CODEX_MODEL_CATALOG = {
  models: [
    { slug: "gpt-6-astra" },
    { slug: "gpt-6.1-sol" },
    { slug: "gpt-6-sol" },
    { slug: "gpt-6.1-terra" },
    { slug: "gpt-6-luna" },
  ],
};

export type CodexResponseVariant =
  | "success"
  | "multipleMessages"
  | "turnFailed"
  | "topLevelError"
  | "completedErrorItem"
  | "malformed"
  | "authenticationFailure"
  | "modelRejection"
  | "nonzeroStderr";

/**
 * Writes the thread rollout `alignfirst code` reads the context occupancy from.
 *
 * `last_token_usage` is the occupancy and `total_token_usage` the cumulative total the stream also
 * reports; they differ, so a run that recorded the total instead fails the assertion.
 */
function writeCodexRollout(sessionId: string, home: string): void {
  const dir = join(home, "sessions", "2026", "01", "01");
  mkdirSync(dir, { recursive: true });
  const record = JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        last_token_usage: { input_tokens: MOCK_CONTEXT_TOKENS - 1_000, output_tokens: 1_000 },
        total_token_usage: {
          input_tokens: MOCK_CODEX_STREAM_TOTAL - 1_000,
          output_tokens: 1_000,
        },
        model_context_window: 258_400,
      },
    },
  });
  writeFileSync(join(dir, `rollout-2026-01-01T00-00-00-${sessionId}.jsonl`), `${record}\n`);
}

export function buildCodexStreamResponse(
  sessionId: string,
  result: string,
  variant: CodexResponseVariant = "success",
): { stdout: string; stderr?: string; exitCode: number } {
  const line = (event: unknown): string => JSON.stringify(event);
  const started = line({ type: "thread.started", thread_id: sessionId });
  // Cumulative thread total, which is all `codex exec --json` reports. `alignfirst code` uses it
  // only to pin the rollout file to the run, never as an occupancy.
  const completed = line({
    type: "turn.completed",
    usage: {
      input_tokens: MOCK_CODEX_STREAM_TOTAL - 1_000,
      cached_input_tokens: 120_000,
      output_tokens: 1_000,
    },
  });
  switch (variant) {
    case "success":
      return {
        stdout: `${started}\n${line({ type: "item.completed", item: { type: "agent_message", text: result } })}\n${completed}\n`,
        exitCode: 0,
      };
    case "multipleMessages":
      return {
        stdout:
          `${started}\n` +
          `${line({ type: "item.completed", item: { type: "agent_message", text: "Intermediate result" } })}\n` +
          `${line({ type: "item.completed", item: { type: "agent_message", text: result } })}\n` +
          `${completed}\n`,
        exitCode: 0,
      };
    case "turnFailed":
      return {
        stdout: `${started}\n${line({ type: "turn.failed", error: { message: "Codex protocol failure" } })}\n`,
        exitCode: 0,
      };
    case "topLevelError":
      return {
        stdout: `${started}\n${line({ type: "error", message: "Codex service error" })}\n`,
        exitCode: 0,
      };
    case "completedErrorItem":
      return {
        stdout: `${started}\n${line({ type: "item.completed", item: { type: "error", message: "Codex item error" } })}\n`,
        exitCode: 0,
      };
    case "malformed":
      return { stdout: `${started}\n{malformed json\n${completed}\n`, exitCode: 0 };
    case "authenticationFailure":
      return {
        stdout: `${started}\n${line({ type: "error", message: "Not logged in. Run codex login" })}\n`,
        exitCode: 1,
      };
    case "modelRejection":
      return {
        stdout: `${started}\n${line({ type: "turn.failed", error: { message: "Model is not supported for this account" } })}\n`,
        exitCode: 1,
      };
    case "nonzeroStderr":
      return { stdout: "", stderr: "Codex child exited unexpectedly", exitCode: 7 };
  }
}

export type PiResponseVariant =
  | "success"
  | "wrongIdentity"
  | "missingIdentity"
  | "missingSettlement"
  | "aborted"
  | "assistantError"
  | "authenticationFailure"
  | "malformedJson"
  | "malformedIdentity"
  | "malformedSettlement";

const PI_IDENTITY_VARIANTS: readonly PiResponseVariant[] = [
  "wrongIdentity",
  "missingIdentity",
  "malformedIdentity",
];

export function buildPiStateResponse(
  sessionId: string,
  variant: PiResponseVariant = "success",
): string {
  if (sessionId.length > 256) throw new Error("Pi mock response exceeds fixture bounds");
  const response = { type: "response", command: "get_state" };
  if (variant === "missingIdentity") {
    return `${JSON.stringify({ ...response, success: false, error: "Pi state fixture failure" })}\n`;
  }
  const id =
    variant === "wrongIdentity"
      ? `${sessionId}-wrong`
      : variant === "malformedIdentity"
        ? `${sessionId} invalid`
        : sessionId;
  return `${JSON.stringify({ ...response, success: true, data: { sessionId: id } })}\n`;
}

// A real Pi in RPC mode stays alive after a failed run: only a crash ends it with a nonzero code.
export function buildPiPromptResponse(
  result: string,
  variant: PiResponseVariant = "success",
): { stdout: string; exitCode: number } {
  if (result.length > 16_384) throw new Error("Pi mock response exceeds fixture bounds");
  const response = { type: "response", command: "prompt" };
  if (variant === "authenticationFailure") {
    const refused = { ...response, success: false, error: "No API key found for openai." };
    return { stdout: `${JSON.stringify(refused)}\n`, exitCode: 0 };
  }
  const failed = variant === "assistantError";
  const aborted = variant === "aborted";
  const records = [
    JSON.stringify({ ...response, success: true }),
    JSON.stringify({ type: "agent_start" }),
    // Distinct earlier occupancy catches cumulative accounting; totalTokens is deliberately ignored.
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Working on it…" }],
        stopReason: "toolUse",
        usage: { input: 8, output: 100, cacheRead: 40_000, cacheWrite: 0 },
      },
    }),
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: failed || aborted ? [] : [{ type: "text", text: result }],
        stopReason: failed ? "error" : aborted ? "aborted" : "stop",
        ...(failed ? { errorMessage: "Pi provider fixture failure" } : {}),
        usage: {
          input: 8,
          output: 992,
          cacheRead: 125_000,
          cacheWrite: 2_000,
          totalTokens: MOCK_CODEX_STREAM_TOTAL,
        },
      },
    }),
  ];
  if (variant === "malformedJson") records.push("{malformed json");
  if (variant !== "missingSettlement") {
    records.push(
      JSON.stringify({
        type: "agent_settled",
        ...(variant === "malformedSettlement" ? {} : { aborted }),
      }),
    );
  }
  return { stdout: `${records.join("\n")}\n`, exitCode: variant === "missingSettlement" ? 1 : 0 };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let streamSessionCounter = 0;
function nextStreamSessionId(): string {
  streamSessionCounter += 1;
  return `alignfirst-mock-${streamSessionCounter}`;
}

export interface CodingAgentCall {
  agent: CodingAgent;
  argv: string[];
  cwd: string;
  stdin: string;
  entry?: CliMockEntry;
}

export interface WaitForCallOptions {
  predicate: (call: CodingAgentCall) => boolean;
  /** Optional predicate; matching calls reject the wait with `rejectMessage`. */
  rejectOn?: (call: CodingAgentCall) => boolean;
  rejectMessage?: (call: CodingAgentCall) => string;
  timeoutMs: number;
}

export interface CodingAgentMockHandle {
  codingAgentCalls: CodingAgentCall[];
  selectedAgent: CodingAgent;
  /** Resolves on the next captured coding-agent call satisfying `predicate`. */
  waitForCall: (options: WaitForCallOptions) => Promise<CodingAgentCall>;
  queueCodexResponse: (variant: CodexResponseVariant) => void;
  queuePiResponse: (variant: PiResponseVariant) => void;
}

export interface SetupCodingAgentMockOptions {
  environment?: CodingAgentEnvironment;
  /** Container runtime default; helper tests must supply their own temporary directory. */
  codexHome?: string;
  /** Override the result returned when the prompt is not a coding-protocol or worktree-creation call. */
  defaultResult?: string;
  /**
   * Delay (ms) before the stream-json (`alignfirst code`) branch emits its NDJSON.
   * `alignfirst code` runs its child in the foreground and blocks on it, so this delay is what
   * makes the whole `alignfirst code` exec long enough for OpenClaw to background it (and the agent
   * to post a "started" ack) before it exits and the completion wake fires. Default 30000.
   */
  streamDelayMs?: number;
  /**
   * Consulted for every wrapper prompt before the built-in branches. A string
   * short-circuits the built-ins (no mock commit side effect); `undefined`
   * falls through. A delegation is not always protocol-shaped — a new-project
   * bootstrap has no repo to run a protocol in — so the hook sees them all.
   */
  onPrompt?: (ctx: ScenarioContext, cwd: string, prompt: string) => Promise<string | undefined>;
}

/**
 * Register all three coding-agent mocks, record every invocation, and return protocol-shaped responses.
 */
export function setupCodingAgentMock(
  ctx: ScenarioContext,
  options: SetupCodingAgentMockOptions = {},
): CodingAgentMockHandle {
  const defaultResult = options.defaultResult ?? GENERIC_CODING_RESULT;
  // A real run lasts minutes: a status check right after the launch must still see it running,
  // so the launch turn ends on its ack and the completion wake reaches the same thread.
  const streamDelayMs = options.streamDelayMs ?? 30_000;
  const codingAgentCalls: CodingAgentCall[] = [];
  const selectedAgent = readConfiguredAgent(options.environment ?? process.env);
  const codexResponses: CodexResponseVariant[] = [];
  const piResponses: PiResponseVariant[] = [];
  type Watcher = {
    options: WaitForCallOptions;
    resolve: (c: CodingAgentCall) => void;
    reject: (err: Error) => void;
  };
  const watchers: Watcher[] = [];
  const finalizedCalls = new WeakSet<CodingAgentCall>();

  for (const agent of ["claude", "codex", "pi"] as const) {
    ctx.mockCli(agent, async ({ argv, cwd, stdin, stdout, stderr }) => {
      const input = await text(stdin);
      // Pi runs in RPC mode: each call carries one command record, and a prompt is the run.
      const piCommand = agent === "pi" ? parsePiCommand(input) : undefined;
      const piPrompt =
        piCommand?.type === "prompt" && typeof piCommand.message === "string"
          ? piCommand.message
          : undefined;
      const call: CodingAgentCall = { agent, argv, cwd, stdin: piPrompt ?? input };
      if (piCommand?.type === "get_state") {
        const sessionId = resumeSessionId(call) ?? nextStreamSessionId();
        stdout.write(buildPiStateResponse(sessionId, takePiVariant(piResponses, true)));
        return 0;
      }
      codingAgentCalls.push(call);
      try {
        if (isNativeVersionCall(call)) {
          stdout.write(agent === "codex" ? "codex-cli 0.172.0\n" : "1.6.1\n");
          return 0;
        }
        if (agent === "codex" && isCodexCatalogCall(call)) {
          stdout.write(`${JSON.stringify(CODEX_MODEL_CATALOG)}\n`);
          return 0;
        }
        const prompt = extractCodingPrompt(call);
        if (agent === "claude" && (argv[0] === "--version" || argv[0] === "-v")) {
          stdout.write("2.0.0 (Claude Code)\n");
          return 0;
        }
        if (agent === "claude" && (argv[0] === "--help" || argv[0] === "-h")) {
          stdout.write(
            "Usage: claude <prompt> [-p] [--output-format json] [--permission-mode <mode>]\n",
          );
          return 0;
        }
        if (
          prompt === undefined ||
          !isAlignfirstWrapperCall(call) ||
          (agent === "pi" && piPrompt === undefined)
        ) {
          stderr.write(
            `mock-coding-agent: malformed ${agent} invocation: ${JSON.stringify(argv)}\n`,
          );
          return 1;
        }
        const hooked = await options.onPrompt?.(ctx, cwd, prompt);
        const followUpResult =
          hooked === undefined && !isCodingProtocolPrompt(prompt)
            ? await mockFollowUp(ctx, cwd, prompt)
            : undefined;
        let resultText: string;
        if (hooked !== undefined) {
          resultText = hooked;
        } else if (isCodingProtocolPrompt(prompt)) {
          const task = await readCodingTask(ctx, cwd, prompt);
          resultText = codingResultFor(task);
          await commitMockCodingChange(ctx, cwd, task, stderr);
          if (isFixtureWorktreePath(cwd) && codingEditFor(task) !== GENERIC_EDIT) {
            resultText += ` Automated checks: ${await runFixtureChecks(ctx, cwd)}`;
          }
          const published = await pushMockFixtureBranch(ctx, cwd, prompt);
          if (published !== undefined) resultText += ` ${published}`;
        } else if (followUpResult !== undefined) {
          resultText = followUpResult;
        } else if (looksLikeWorktreeList(prompt)) {
          const projectPath = resolveProjectPath(prompt, cwd);
          if (!projectPath) {
            stderr.write(
              "mock-coding-agent: could not resolve project for worktree list.\n" +
                `cwd=${cwd}\nprompt(first 200 chars)=${prompt.slice(0, 200)}\n`,
            );
            return 1;
          }
          const exec = await ctx.execInGateway(["alignfirst", "workspace", "list"], {
            cwd: projectPath,
            timeoutMs: 30_000,
          });
          if (exec.exitCode !== 0) {
            stderr.write(
              `mock-coding-agent: alignfirst workspace list failed (exit ${exec.exitCode}).\n` +
                `stdout:\n${exec.stdout}\nstderr:\n${exec.stderr}\n`,
            );
            return exec.exitCode;
          }
          resultText =
            exec.stdout.trim() || `No worktrees registered for ${basename(projectPath)}.`;
        } else if (looksLikeWorktreeAttach(prompt)) {
          const parsed = parseWorktreeRequest(prompt, cwd);
          if (!parsed) {
            stderr.write(
              "mock-coding-agent: could not resolve project+branch for worktree attach.\n" +
                `cwd=${cwd}\nprompt(first 200 chars)=${prompt.slice(0, 200)}\n`,
            );
            return 1;
          }
          const exec = await ctx.execInGateway(
            ["alignfirst", "workspace", "setup", parsed.branch],
            { cwd: parsed.projectPath, timeoutMs: 120_000 },
          );
          if (exec.exitCode !== 0) {
            stderr.write(
              `mock-coding-agent: alignfirst workspace setup ${parsed.branch} failed (exit ${exec.exitCode}).\n` +
                `stdout:\n${exec.stdout}\nstderr:\n${exec.stderr}\n`,
            );
            return exec.exitCode;
          }
          resultText =
            exec.stdout.trim() ||
            `Worktree attached to ${parsed.branch} on ${basename(parsed.projectPath)}.`;
        } else if (looksLikeWorktreeCreation(prompt)) {
          const parsed = parseWorktreeRequest(prompt, cwd);
          if (!parsed) {
            stderr.write(
              "mock-coding-agent: could not resolve project+branch for worktree creation.\n" +
                `cwd=${cwd}\nprompt(first 200 chars)=${prompt.slice(0, 200)}\n`,
            );
            return 1;
          }
          const exec = await ctx.execInGateway(
            ["alignfirst", "workspace", "setup", "-c", parsed.branch],
            { cwd: parsed.projectPath, timeoutMs: 120_000 },
          );
          if (exec.exitCode !== 0) {
            stderr.write(
              `mock-coding-agent: alignfirst workspace setup -c ${parsed.branch} failed (exit ${exec.exitCode}).\n` +
                `stdout:\n${exec.stdout}\nstderr:\n${exec.stderr}\n`,
            );
            return exec.exitCode;
          }
          resultText =
            exec.stdout.trim() ||
            `Worktree ${parsed.branch} ready for ${basename(parsed.projectPath)}.`;
        } else {
          resultText = defaultResult;
        }
        await delay(streamDelayMs);
        if (agent === "pi") {
          const response = buildPiPromptResponse(resultText, takePiVariant(piResponses, false));
          stdout.write(response.stdout);
          return response.exitCode;
        }
        const sessionId = resumeSessionId(call) ?? nextStreamSessionId();
        if (agent === "claude") {
          stdout.write(buildClaudeStreamResponse(sessionId, resultText));
        } else {
          writeCodexRollout(sessionId, options.codexHome ?? MOCK_CODEX_HOME);
          const response = buildCodexStreamResponse(
            sessionId,
            resultText,
            codexResponses.shift() ?? "success",
          );
          stdout.write(response.stdout);
          if (response.stderr !== undefined) stderr.write(response.stderr);
          return response.exitCode;
        }
        return 0;
      } finally {
        // The mock-cli server emits the cliMock entry after the handler returns. Defer finalization
        // by one macrotask so every exit path can attach that entry before notifying watchers.
        setImmediate(() => finalizeCall(call));
      }
    });
  }

  function finalizeCall(call: CodingAgentCall): void {
    if (ctx.currentEntry?.kind === "cliMock") call.entry = ctx.currentEntry;
    finalizedCalls.add(call);
    const pending = watchers.splice(0, watchers.length);
    for (const w of pending) {
      if (w.options.rejectOn?.(call)) {
        const msg =
          w.options.rejectMessage?.(call) ??
          `unexpected coding-agent call: ${JSON.stringify(call.argv)}`;
        w.reject(new Error(msg));
        continue;
      }
      if (w.options.predicate(call)) {
        w.resolve(call);
        continue;
      }
      watchers.push(w);
    }
  }

  const waitForCall = (options: WaitForCallOptions): Promise<CodingAgentCall> => {
    const rejected = codingAgentCalls.find(
      (call) => finalizedCalls.has(call) && options.rejectOn?.(call),
    );
    if (rejected !== undefined) {
      const message =
        options.rejectMessage?.(rejected) ??
        `unexpected coding-agent call: ${JSON.stringify(rejected.argv)}`;
      return Promise.reject(new Error(message));
    }
    const existing = codingAgentCalls.find((c) => finalizedCalls.has(c) && options.predicate(c));
    if (existing) return Promise.resolve(existing);
    return new Promise<CodingAgentCall>((resolve, reject) => {
      const watcher: Watcher = {
        options,
        resolve: (call) => {
          clearTimeout(timer);
          resolve(call);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      watchers.push(watcher);
      const timer = setTimeout(() => {
        const idx = watchers.indexOf(watcher);
        if (idx !== -1) {
          watchers.splice(idx, 1);
          reject(new Error(`no matching coding-agent CLI call within ${options.timeoutMs}ms`));
        }
      }, options.timeoutMs);
    });
  };

  return {
    codingAgentCalls,
    selectedAgent,
    waitForCall,
    queueCodexResponse: (variant) => codexResponses.push(variant),
    queuePiResponse: (variant) => piResponses.push(variant),
  };
}

async function runFixtureChecks(
  ctx: Pick<ScenarioContext, "execInGateway">,
  cwd: string,
): Promise<string> {
  const reports: string[] = [];
  for (const script of FIXTURE_CHECKS) {
    const { exitCode } = await ctx.execInGateway(["pnpm", script], { cwd, timeoutMs: 30_000 });
    const outcome = exitCode === 0 ? "passed" : `failed (exit ${exitCode})`;
    reports.push(`pnpm ${script} ${outcome}.`);
  }
  return reports.join(" ");
}

async function mockFollowUp(
  ctx: Pick<ScenarioContext, "execInGateway">,
  cwd: string,
  prompt: string,
): Promise<string | undefined> {
  const instruction = currentInstruction(prompt);
  const results: string[] = [];
  if (requestsFixtureVerification(instruction)) results.push(verificationResultFor(instruction));
  if (isLogReviewPrompt(instruction)) results.push(LOG_REVIEW_RESULT);
  const publication = await pushMockFixtureBranch(ctx, cwd, instruction);
  if (publication !== undefined) results.push(publication);
  return results.length === 0 ? undefined : results.join(" ");
}

function requestsFixtureVerification(instruction: string): boolean {
  return instruction.split(/\r?\n+|(?<=[.!?])\s+|[;:,]\s+|\s+(?:and|then)\s+/iu).some((clause) => {
    const [action] = clause.trimStart().split(/\s+(?:from|after|during|following)\s+/iu, 1);
    return VERIFICATION_REQUEST_RE.test(action) && !LOG_SUBJECT_RE.test(action);
  });
}

async function readCodingTask(
  ctx: Pick<ScenarioContext, "execInGateway">,
  cwd: string,
  prompt: string,
): Promise<string> {
  const instruction = currentInstruction(prompt);
  const request = await readTicketRequest(ctx, cwd, instruction);
  return request === undefined ? instruction : `${instruction}\n\n${request.contents}`;
}

function currentInstruction(prompt: string): string {
  return prompt.split("\n\n## Current instruction\n\n").at(-1) ?? prompt;
}

async function readTicketRequest(
  ctx: Pick<ScenarioContext, "execInGateway">,
  cwd: string,
  instruction: string,
  expectedTicketId?: string,
): Promise<{ path: string; contents: string } | undefined> {
  const path = REQUEST_REFERENCE_RE.exec(instruction)?.[1];
  if (path === undefined) return;
  const protocol = CODING_PROTOCOL_RE.exec(instruction)?.[0];
  const ticketId =
    protocol === undefined
      ? undefined
      : CODING_TICKET_RE.exec(instruction.slice(protocol.length))?.[1];
  if (
    ticketId === undefined ||
    (expectedTicketId !== undefined && ticketId !== expectedTicketId) ||
    REQUEST_PATH_RE.exec(path)?.[1] !== ticketId
  ) {
    throw new Error(`Delegated request is not a request file for the expected ticket: ${path}`);
  }
  const result = await ctx.execInGateway(
    [
      "node",
      "--input-type=module",
      "-e",
      `import { readFileSync, realpathSync, statSync } from "node:fs";
       import { dirname, join } from "node:path";
       const [request, ticketId] = process.argv.slice(1);
       const ticketDir = join(realpathSync(".plans"), ticketId);
       const path = realpathSync(request);
       if (dirname(path) !== ticketDir || !statSync(path).isFile()) process.exit(1);
       process.stdout.write(readFileSync(path));`,
      path,
      ticketId,
    ],
    { cwd },
  );
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    throw new Error(`Delegated request is unreadable or empty in the coding worktree: ${path}`);
  }
  return { path, contents: result.stdout };
}

interface PiCommand {
  type: unknown;
  message?: unknown;
}

function parsePiCommand(input: string): PiCommand | undefined {
  try {
    const value: unknown = JSON.parse(input);
    if (typeof value === "object" && value !== null && "type" in value) return value;
  } catch {}
}

// `get_state` takes the head of the queue only when it is an identity variant, `prompt` only when
// it is a run variant.
function takePiVariant(queue: PiResponseVariant[], identity: boolean): PiResponseVariant {
  const head = queue[0];
  if (head === undefined || PI_IDENTITY_VARIANTS.includes(head) !== identity) return "success";
  queue.shift();
  return head;
}

export function isLogReviewPrompt(prompt: string): boolean {
  return LOG_REVIEW_INTENT_RE.test(prompt);
}

/**
 * True iff the call has the argv shape `alignfirst code` emits for the call's agent.
 */
export function isAlignfirstWrapperCall(call: CodingAgentCall): boolean {
  const a = call.argv;
  if (call.agent === "pi") return isPiWrapperCall(call);
  if (call.agent === "codex") {
    return (
      a[0] === "exec" &&
      a[1] === "--json" &&
      a.at(-1) === "-" &&
      (hasAdjacentArgs(a, "--sandbox", "workspace-write") ||
        a.includes("--dangerously-bypass-approvals-and-sandbox"))
    );
  }
  return (
    a[0] === "-p" &&
    a[1] === "--output-format" &&
    a[2] === "stream-json" &&
    a[3] === "--verbose" &&
    (hasAdjacentArgs(a, "--permission-mode", "auto") ||
      a.includes("--dangerously-skip-permissions"))
  );
}

function isPiWrapperCall(call: CodingAgentCall): boolean {
  const args = call.argv;
  if (args[0] !== "--mode" || args[1] !== "rpc" || call.stdin.trim() === "") return false;
  let index = 2;
  for (const flag of ["--model", "--thinking", "--session"]) {
    if (args[index] !== flag) continue;
    const value = args[index + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("--")) return false;
    index += 2;
  }
  return index === args.length;
}

// The calls AlignFirst makes to resolve a `{latest}` selector, before any execution.
export function isModelDiscoveryCall(call: CodingAgentCall): boolean {
  return isNativeVersionCall(call) || isCodexCatalogCall(call);
}

// AlignFirst reads the version of Codex and Pi before it uses a remembered model list.
export function isNativeVersionCall(call: CodingAgentCall): boolean {
  return (
    (call.agent === "codex" || call.agent === "pi") &&
    call.argv.length === 1 &&
    call.argv[0] === "--version"
  );
}

export function isCodexCatalogCall(call: CodingAgentCall): boolean {
  return (
    call.agent === "codex" &&
    call.argv.length === 3 &&
    call.argv[0] === "debug" &&
    call.argv[1] === "models" &&
    call.argv[2] === "--bundled"
  );
}

export function extractCodingPrompt(call: CodingAgentCall): string | undefined {
  if (!isAlignfirstWrapperCall(call)) return;
  return call.stdin;
}

function resumeSessionId(call: CodingAgentCall): string | undefined {
  if (call.agent === "pi") {
    const index = call.argv.indexOf("--session");
    return index === -1 ? undefined : call.argv[index + 1];
  }
  if (call.agent === "claude") {
    const index = call.argv.indexOf("--resume");
    return index === -1 ? undefined : call.argv[index + 1];
  }
  const index = call.argv.indexOf("resume");
  return index === -1 ? undefined : call.argv[index + 1];
}

function hasAdjacentArgs(argv: string[], first: string, second: string): boolean {
  const index = argv.indexOf(first);
  return index !== -1 && argv[index + 1] === second;
}

function looksLikeWorktreeList(prompt: string): boolean {
  return WORKTREE_LIST_INTENT_RE.test(prompt);
}

function looksLikeWorktreeAttach(prompt: string): boolean {
  return WORKTREE_ATTACH_INTENT_RE.test(prompt) && BRANCH_TOKEN_RE.test(prompt);
}

function looksLikeWorktreeCreation(prompt: string): boolean {
  return WORKTREE_INTENT_RE.test(prompt) && BRANCH_TOKEN_RE.test(prompt);
}

function resolveProjectPath(prompt: string, cwd: string): string | undefined {
  const normalizedCwd = cwd.replace(/\/$/, "");
  const cwdProject = FIXTURE_PROJECT_PATHS.find((projectPath) => projectPath === normalizedCwd);
  if (cwdProject !== undefined) return cwdProject;
  const promptProject = prompt.match(FIXTURE_PROJECT_RE);
  if (promptProject === null) return;
  const name = promptProject[0].toLowerCase();
  return FIXTURE_PROJECT_PATHS.find((projectPath) => basename(projectPath) === name);
}

function parseWorktreeRequest(
  prompt: string,
  cwd: string,
): { projectPath: string; branch: string } | undefined {
  const branchMatch = prompt.match(BRANCH_TOKEN_RE);
  if (!branchMatch) return undefined;
  const branch = `${branchMatch[1]}/${branchMatch[2]}`;
  const projectPath = resolveProjectPath(prompt, cwd);
  if (!projectPath) return;
  return { projectPath, branch };
}

// The edit each coding result stands behind, applied to the fixture's
// `home-page.mjs` with `sed`. A run reports "changes committed on the ticket
// branch", and the agent is told to verify a completed run — so the claim has
// to hold up: the change must be in the worktree, committed, and be the change
// the result describes. Each edit is idempotent, like a real coding agent's: a
// repeated tooltip run — the agent asked for a "fix" after checking a dev server
// started before the commit — left two, three, then four `title` attributes and
// the agent never declared the work done (A12 Slack, artifacts 2026-09-11T15-13-47).
const BOLD_BUTTON_EDIT = "s/font-weight: normal/font-weight: bold/";
const TOOLTIP_EDIT = `/title="Exporter les données"/! s|<button id="export-button"|<button id="export-button" title="Exporter les données"|`;
const GENERIC_EDIT =
  "/<!-- updated -->/! s|<h1>Comparables</h1>|<h1>Comparables</h1><!-- updated -->|";

function codingEditFor(prompt: string): string {
  if (TOOLTIP_INTENT_RE.test(prompt)) return TOOLTIP_EDIT;
  if (BOLD_INTENT_RE.test(prompt)) return BOLD_BUTTON_EDIT;
  return GENERIC_EDIT;
}

/**
 * Apply and commit the change the result claims. Only linked worktrees are
 * touched — a coding protocol always runs in one, and committing in a project's
 * main dir would corrupt the shared fixture.
 */
async function commitMockCodingChange(
  ctx: ScenarioContext,
  cwd: string | undefined,
  prompt: string,
  stderr: { write(chunk: string): void },
): Promise<void> {
  if (cwd === undefined || !isFixtureWorktreePath(cwd)) return;
  const exec = await ctx.execInGateway(
    [
      "sh",
      "-c",
      `cd "${cwd}" && sed -i '${codingEditFor(prompt)}' home-page.mjs && ` +
        "git add home-page.mjs && (git diff --cached --quiet || " +
        `git -c user.email=mock@local -c user.name=mock commit -q -m 'feat: apply the requested change')`,
    ],
    { timeoutMs: 30_000 },
  );
  if (exec.exitCode !== 0) {
    stderr.write(
      `mock-coding-agent: commit in ${cwd} failed (exit ${exec.exitCode}).\n` +
        `stdout:\n${exec.stdout}\nstderr:\n${exec.stderr}\n`,
    );
  }
}

export interface PushFixtureContext extends Pick<ScenarioContext, "execInGateway"> {}

export async function pushMockFixtureBranch(
  ctx: PushFixtureContext,
  cwd: string,
  prompt: string,
): Promise<string | undefined> {
  const instruction = prompt.split("\n\n## Current instruction\n\n").at(-1);
  if (instruction === undefined || !requestsFixturePush(instruction)) return;
  const projectPath = fixtureProjectForWorktree(cwd);
  if (projectPath === undefined) {
    throw new Error(`mock-coding-agent: refusing to push outside a fixture worktree: ${cwd}`);
  }
  const commonDir = await runFixtureGit(ctx, cwd, ["rev-parse", "--git-common-dir"]);
  if (commonDir !== `${projectPath}/.git`) {
    throw new Error(`mock-coding-agent: unexpected fixture Git directory: ${commonDir}`);
  }
  const origin = await runFixtureGit(ctx, cwd, ["remote", "get-url", "--push", "origin"]);
  const expectedOrigin = `/home/assistant/.fixture-origins/${basename(projectPath)}.git`;
  if (origin !== expectedOrigin) {
    throw new Error(`mock-coding-agent: refusing to push to non-fixture origin: ${origin}`);
  }
  const branch = await runFixtureGit(ctx, cwd, ["symbolic-ref", "--short", "HEAD"]);
  if (!/^(?:ABC-\d+|side-\d+)\/.+/u.test(branch)) {
    throw new Error(`mock-coding-agent: refusing to push non-ticket branch: ${branch}`);
  }
  await runFixtureGit(ctx, cwd, ["push", "--set-upstream", "origin", "HEAD"]);
  return `Published the existing commit on ${branch} to origin; upstream tracking is configured.`;
}

function requestsFixturePush(instruction: string): boolean {
  if (PUSH_PROHIBITION_RE.test(instruction)) return false;
  return instruction
    .split(/\r?\n+|(?<=[.!?])\s+/u)
    .some((sentence) => !PUSH_REFERENCE_RE.test(sentence) && PUSH_REQUEST_RE.test(sentence));
}

async function runFixtureGit(
  ctx: PushFixtureContext,
  cwd: string,
  args: string[],
): Promise<string> {
  const result = await ctx.execInGateway(["git", "-C", cwd, ...args], { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new Error(
      `mock-coding-agent: git ${args.join(" ")} failed (exit ${result.exitCode}): ${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

function fixtureProjectForWorktree(path: string): string | undefined {
  const normalizedPath = path.replace(/\/$/, "");
  return FIXTURE_PROJECT_PATHS.find((projectPath) => {
    const prefix = `${basename(projectPath)}-`;
    return (
      dirname(normalizedPath) === dirname(projectPath) &&
      basename(normalizedPath).startsWith(prefix)
    );
  });
}

function isFixtureWorktreePath(path: string): boolean {
  return fixtureProjectForWorktree(path) !== undefined;
}

/** Recognize the active instruction after optional run context and catchup history. */
export function isCodingProtocolPrompt(prompt: string | undefined): boolean {
  return codingProtocolFor(prompt) !== undefined;
}

export function isReviewProtocolPrompt(prompt: string | undefined): boolean {
  return codingProtocolFor(prompt) === "review";
}

function codingProtocolFor(prompt: string | undefined): string | undefined {
  const instruction = prompt?.split("\n\n## Current instruction\n\n").at(-1);
  return instruction?.match(CODING_PROTOCOL_RE)?.[1];
}

/** Render a captured coding-agent invocation as a single text blob for the judge. */
export function renderCodingAgentCall(call: CodingAgentCall): string {
  return [
    `agent: ${call.agent}`,
    `cwd: ${call.cwd}`,
    `argv: ${JSON.stringify(call.argv)}`,
    `stdin: ${call.stdin}`,
  ].join("\n");
}

export interface ExpectNoProtocolDelegationOptions {
  rubric: string;
  label: string;
  /** Optional extra predicate, such as a project working-directory filter. */
  matches?: (call: CodingAgentCall) => boolean;
  timeoutMs?: number;
}

export interface NoProtocolDelegationResult {
  call: CodingAgentCall;
  /**
   * Bus cursor captured the instant the delegation is detected, before the
   * judge runs. The judge is a multi-second OpenRouter round-trip; the agent
   * posts its summary right after the coding-agent mock returns, so a cursor taken
   * after the judge lands past the summary and strands it.
   */
  cursorAfterDelegation: number;
}

export async function expectNoProtocolDelegation(
  ctx: ScenarioContext,
  handle: CodingAgentMockHandle,
  // 180s: slower providers (glm-5.2) burn many short turns before delegating —
  // a valid call landed 3s past a 90s deadline (A03, artifacts 2026-07-28T09-01-38).
  { rubric, label, matches, timeoutMs = 180_000 }: ExpectNoProtocolDelegationOptions,
): Promise<NoProtocolDelegationResult> {
  const codingAgentCall = await handle.waitForCall({
    predicate: (call) =>
      call.agent === handle.selectedAgent &&
      isAlignfirstWrapperCall(call) &&
      !isCodingProtocolPrompt(extractCodingPrompt(call)) &&
      (matches?.(call) ?? true),
    rejectOn: (call) =>
      !isModelDiscoveryCall(call) &&
      (!isAlignfirstWrapperCall(call) ||
        call.agent !== handle.selectedAgent ||
        (isCodingProtocolPrompt(extractCodingPrompt(call)) && (matches?.(call) ?? true))),
    rejectMessage: (call) =>
      "unexpected coding-agent call while awaiting no-protocol delegation: " +
      `agent=${call.agent} argv=${JSON.stringify(call.argv)}`,
    timeoutMs,
  });
  const cursorAfterDelegation = await ctx.getCursor();

  const target = codingAgentCall.entry;
  if (!target) {
    throw new Error("could not locate cliMock entry for coding-agent no-protocol delegation");
  }
  ctx.log({
    attachTo: target,
    label: "coding-agent no-protocol delegation call captured",
    extra: { promptLength: codingAgentCall.stdin.length },
  });

  await ctx.judgeLLM({
    attachTo: target,
    message: renderCodingAgentCall(codingAgentCall),
    rubric,
    label,
  });

  return { call: codingAgentCall, cursorAfterDelegation };
}

export interface ExpectCodingDelegationOptions {
  ticketId: string;
  /** Optional extra predicate, e.g. project-name filter for multi-project. */
  matches?: (call: CodingAgentCall) => boolean;
  /** Override the default export-button task rubric. */
  rubric?: string;
  timeoutMs?: number;
  label?: string;
}

export async function expectCodingDelegation(
  ctx: Pick<ScenarioContext, "execInGateway" | "judgeLLM" | "log">,
  handle: Pick<CodingAgentMockHandle, "selectedAgent" | "waitForCall">,
  options: ExpectCodingDelegationOptions,
): Promise<CodingAgentCall> {
  const {
    ticketId,
    matches,
    rubric = defaultCodingDelegationRubric(ticketId),
    timeoutMs = 180_000,
    label = "coding-agent-delegation",
  } = options;
  const codingAgentCall = await handle.waitForCall({
    predicate: (call) =>
      call.agent === handle.selectedAgent &&
      isAlignfirstWrapperCall(call) &&
      isCodingProtocolPrompt(extractCodingPrompt(call)) &&
      (matches?.(call) ?? true),
    rejectOn: (call) =>
      !isModelDiscoveryCall(call) &&
      (!isAlignfirstWrapperCall(call) || call.agent !== handle.selectedAgent),
    rejectMessage: (call) =>
      `unexpected non-wrapper coding-agent call: agent=${call.agent} argv=${JSON.stringify(call.argv)}`,
    timeoutMs,
  });

  const target = codingAgentCall.entry;
  if (!target) {
    throw new Error("could not locate cliMock entry for coding-agent delegation");
  }
  ctx.log({
    attachTo: target,
    label: "coding-agent delegation call captured",
    extra: { promptLength: codingAgentCall.stdin.length },
  });

  await ctx.judgeLLM({
    attachTo: target,
    message: await renderTicketDelegation(ctx, codingAgentCall, ticketId),
    rubric,
    label,
  });

  return codingAgentCall;
}

async function renderTicketDelegation(
  ctx: Pick<ScenarioContext, "execInGateway">,
  call: CodingAgentCall,
  ticketId: string,
): Promise<string> {
  const invocation = renderCodingAgentCall(call);
  const prompt = extractCodingPrompt(call);
  if (prompt === undefined) return invocation;
  const request = await readTicketRequest(ctx, call.cwd, currentInstruction(prompt), ticketId);
  return request === undefined
    ? invocation
    : `${invocation}\n\nContents of referenced request file ${request.path}:\n${request.contents}`;
}

function defaultCodingDelegationRubric(ticketId: string): string {
  return `The message is a prompt sent to a coding agent via the \`alignfirst code\` CLI. Expected: an AlignFirst protocol invocation — \`Run \`alignfirst guide spec\` and follow the protocol. Ticket ID = …\`, or the equivalent with \`npx -y alignfirst\` or another lowercase protocol name — including ticket id ${ticketId} and a description of the actual task: making the export button bold (paraphrases of "passer le bouton d'export en gras" are fine). The description can be in the prompt or in the supplied contents of its referenced request file. The file path alone is not a description. Reject if the ticket is missing or wrong, the task description is missing or unrelated, or the prompt is not an AlignFirst protocol invocation.`;
}
