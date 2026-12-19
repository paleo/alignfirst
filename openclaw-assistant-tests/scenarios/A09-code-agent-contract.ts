import { writeFile } from "node:fs/promises";
import type { ScenarioContext } from "@alignfirst/openclaw-test";
import {
  type CodingAgent,
  MOCK_AGENT_PROFILE,
  PI_CONTRACT_MODEL,
  readConfiguredAgent,
} from "../scripts/coding-agent-settings.ts";
import { NIMBUS_PROJECT_PATH } from "./_lib/project-fixtures.ts";
import { resetFixtures } from "./_lib/reset-fixture.ts";
import {
  type CodingAgentCall,
  type CodingAgentMockHandle,
  isCodexCatalogCall,
  isModelDiscoveryCall,
  isNativeVersionCall,
  MOCK_CONTEXT_TOKENS,
  type PiResponseVariant,
  setupCodingAgentMock,
} from "./_lib/mock-coding-agent.ts";

const PROJECT_DIR = NIMBUS_PROJECT_PATH;
const TICKET_ID = "ABC-090";
const NEW_MESSAGE = "Inspect the fixture and report the result.";
const RESUME_MESSAGE = "Continue and confirm the result.";
const CONTRACT_MODELS = { claude: "sonnet", codex: "terra", pi: PI_CONTRACT_MODEL };

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * The deterministic `alignfirst code` contract of the selected coding agent. It covers new and
 * resume runs, the agent's argv and stdin, catchup, and the recorded context size. Failure handling
 * is covered for Codex and Pi only. The scenario runs once per selected coding agent and uses no
 * conversation model or channel.
 */
export default async function codeAgentContract(ctx: ScenarioContext): Promise<void> {
  await resetFixtures(ctx);
  const mock = setupCodingAgentMock(ctx, { streamDelayMs: 0 });
  const agent = await readGatewayAgent(ctx);
  assertEqual(agent, mock.selectedAgent, "runner and gateway coding-agent selectors");

  const first = await runAlignfirstCode(ctx, [
    "new",
    "--ticket",
    TICKET_ID,
    "--message",
    NEW_MESSAGE,
    "--model",
    CONTRACT_MODELS[agent],
  ]);
  assertEqual(first.exitCode, 0, "new alignfirst code exit code");
  const firstSession = await readSession(ctx, first.stdout);
  assertSucceededSession(firstSession, agent, CONTRACT_MODELS[agent]);
  const sessionId = requiredFrontmatter(firstSession, "sessionId");
  assertSelectedNewCall(mock, agent);

  const resumed = await runAlignfirstCode(ctx, [
    "resume",
    sessionId,
    "--message",
    RESUME_MESSAGE,
    "--model",
    CONTRACT_MODELS[agent],
  ]);
  assertEqual(resumed.exitCode, 0, "resume alignfirst code exit code");
  const resumedSession = await readSession(ctx, resumed.stdout);
  assertSucceededSession(resumedSession, agent, CONTRACT_MODELS[agent]);
  assertEqual(requiredFrontmatter(resumedSession, "sessionId"), sessionId, "resumed session id");
  assertEqual(requiredFrontmatter(resumedSession, "ticket"), TICKET_ID, "resumed ticket");
  assertSelectedResumeCall(mock, agent, sessionId);

  await assertLiveCatchup(ctx, mock, agent);

  if (agent === "codex") await assertCodexFailures(ctx, mock);
  if (agent === "pi") await assertPiFailures(ctx, mock, sessionId);

  ctx.markScenarioAsEnded("PASS");
  ctx.log("PASS");
}

async function readGatewayAgent(ctx: ScenarioContext): Promise<CodingAgent> {
  const result = await ctx.execInGateway(["sh", "-lc", 'printf %s "$CODING_AGENT"']);
  if (result.exitCode !== 0)
    throw new Error(`failed to read gateway CODING_AGENT: ${result.stderr}`);
  return readConfiguredAgent({ CODING_AGENT: result.stdout });
}

// The runner's exec is outside OpenClaw's exec runtime: name the assistant's harness.
async function runAlignfirstCode(ctx: ScenarioContext, args: string[]): Promise<ExecResult> {
  return ctx.execInGateway(["alignfirst", "code", ...args], {
    cwd: PROJECT_DIR,
    env: { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" },
    timeoutMs: 60_000,
  });
}

interface SessionSnapshot {
  frontmatter: Record<string, string>;
  result: string;
}

async function readSession(ctx: ScenarioContext, stdout: string): Promise<SessionSnapshot> {
  const relativePath = stdout.match(/^Session file: (.+)$/m)?.[1];
  if (relativePath === undefined) {
    throw new Error(`alignfirst code output has no session-file path: ${JSON.stringify(stdout)}`);
  }
  // The run has ended: its `<stamp>.running.md` file was renamed to `<stamp>.md`.
  const path = `${PROJECT_DIR}/${relativePath.replace(/\.running\.md$/, ".md")}`;
  const read = await ctx.execInGateway(["sed", "-n", "1,160p", path]);
  if (read.exitCode !== 0) throw new Error(`failed to read ${path}: ${read.stderr}`);
  const marker = "\n---- Result ----\n";
  const markerIndex = read.stdout.lastIndexOf(marker);
  if (markerIndex === -1) throw new Error(`session ${path} has no result block`);
  return {
    frontmatter: parseFrontmatter(read.stdout),
    result: read.stdout.slice(markerIndex + marker.length).trim(),
  };
}

function parseFrontmatter(content: string): Record<string, string> {
  const block = content.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (block === undefined) throw new Error("session file has no frontmatter");
  return Object.fromEntries(
    block.split("\n").map((line) => {
      const index = line.indexOf(":");
      return [
        line.slice(0, index),
        line
          .slice(index + 1)
          .trim()
          .replace(/^"|"$/g, ""),
      ];
    }),
  );
}

function assertSucceededSession(session: SessionSnapshot, agent: CodingAgent, model: string): void {
  assertEqual(requiredFrontmatter(session, "ticket"), TICKET_ID, "session ticket");
  assertEqual(requiredFrontmatter(session, "agent"), agent, "session agent");
  assertEqual(requiredFrontmatter(session, "profile"), MOCK_AGENT_PROFILE, "session profile");
  assertEqual(requiredFrontmatter(session, "model"), model, "session user-facing model");
  assertEqual(requiredFrontmatter(session, "status"), "succeeded", "session status");
  assertEqual(requiredFrontmatter(session, "exitReason"), "completed", "session exit reason");
  // The delegation guide's spec-to-plan threshold reads this figure. All mocks end on the same
  // occupancy, and the Codex stream reports a far larger cumulative total: recording that total
  // instead, as `codex exec --json` invites, fails here.
  assertEqual(
    requiredFrontmatter(session, "contextTokens"),
    String(MOCK_CONTEXT_TOKENS),
    "recorded context size",
  );
  assertEqual(requiredFrontmatter(session, "contextCompacted"), "false", "context not compacted");
  assertEqual(
    session.result,
    "Done. Implemented the requested change and verified it. Changes committed on the ticket branch.",
    "session result",
  );
}

function requiredFrontmatter(session: SessionSnapshot, key: string): string {
  const value = session.frontmatter[key];
  if (value === undefined || value === "") throw new Error(`session frontmatter ${key} is missing`);
  return value;
}

function assertSelectedNewCall(mock: CodingAgentMockHandle, agent: CodingAgent): void {
  assertNoOtherAgentExecutions(mock, agent);
  const calls = executionCalls(mock, agent);
  assertEqual(calls.length, 1, "new coding-agent execution count");
  const expected =
    agent === "pi"
      ? ["--mode", "rpc", "--model", PI_CONTRACT_MODEL]
      : agent === "codex"
        ? ["exec", "--json", "--sandbox", "workspace-write", "--model", "gpt-6.1-terra", "-"]
        : [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "auto",
            "--model",
            "sonnet",
          ];
  assertArrayEqual(calls[0]?.argv, expected, "new coding-agent argv");
  const prompt = calls[0]?.stdin;
  if (!prompt?.startsWith("## Run context\n\n")) throw new Error("missing new-run context");
  assertEqual(
    prompt.split("\n\n## Current instruction\n\n").at(-1),
    NEW_MESSAGE,
    "new coding-agent stdin instruction",
  );
  if (agent === "codex") assertCodexCatalogOrder(mock, calls[0]);
}

function assertSelectedResumeCall(
  mock: CodingAgentMockHandle,
  agent: CodingAgent,
  sessionId: string,
): void {
  assertNoOtherAgentExecutions(mock, agent);
  const calls = executionCalls(mock, agent);
  assertEqual(calls.length, 2, "new and resume coding-agent execution count");
  const expected =
    agent === "pi"
      ? ["--mode", "rpc", "--model", PI_CONTRACT_MODEL, "--session", sessionId]
      : agent === "codex"
        ? [
            "exec",
            "--json",
            "--sandbox",
            "workspace-write",
            "--model",
            "gpt-6.1-terra",
            "resume",
            sessionId,
            "-",
          ]
        : [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "auto",
            "--resume",
            sessionId,
            "--model",
            "sonnet",
          ];
  assertArrayEqual(calls[1]?.argv, expected, "resume coding-agent argv");
  assertEqual(calls[1]?.stdin, RESUME_MESSAGE, "resume coding-agent stdin");
}

function assertNoOtherAgentExecutions(mock: CodingAgentMockHandle, agent: CodingAgent): void {
  const unexpected = mock.codingAgentCalls.filter(
    (call) => call.agent !== agent && !isModelDiscoveryCall(call),
  );
  assertEqual(unexpected.length, 0, "other coding-agent execution count");
}

function executionCalls(mock: CodingAgentMockHandle, agent: CodingAgent): CodingAgentCall[] {
  return mock.codingAgentCalls.filter(
    (call) => call.agent === agent && !isModelDiscoveryCall(call),
  );
}

// The assistant memory can outlive a scenario: a remembered model list skips the catalog call.
function assertCodexCatalogOrder(mock: CodingAgentMockHandle, firstExec: CodingAgentCall): void {
  const versionIndex = mock.codingAgentCalls.findIndex(isNativeVersionCall);
  const catalogIndex = mock.codingAgentCalls.findIndex(isCodexCatalogCall);
  const execIndex = mock.codingAgentCalls.indexOf(firstExec);
  if (versionIndex === -1 || versionIndex >= execIndex) {
    throw new Error("Codex version was not read before the first exec");
  }
  if (catalogIndex >= execIndex) {
    throw new Error("Codex bundled catalog was queried after the first exec");
  }
}

async function assertLiveCatchup(
  ctx: ScenarioContext,
  mock: CodingAgentMockHandle,
  agent: CodingAgent,
): Promise<void> {
  const history = "Preserve the export keyboard behavior.";
  await writeFile(`${PROJECT_DIR}/.plans/${TICKET_ID}/A1-request.md`, `# Request\n\n${history}\n`);
  const model = CONTRACT_MODELS[agent];
  const run = await runAlignfirstCode(ctx, [
    "new",
    "--ticket",
    TICKET_ID,
    "--catchup",
    "--protocol",
    "aad",
    "--message",
    NEW_MESSAGE,
    "--model",
    model,
  ]);
  assertEqual(run.exitCode, 0, "live AlignFirst catchup exit code");
  assertSucceededSession(await readSession(ctx, run.stdout), agent, model);
  const call = executionCalls(mock, agent).at(-1);
  if (call === undefined) throw new Error("catchup did not launch the coding agent");
  for (const text of [
    "## Ticket history",
    history,
    "## Current instruction",
    "Run `alignfirst guide aad` and follow the protocol.",
    `Ticket ID = ${TICKET_ID}.`,
    NEW_MESSAGE,
  ]) {
    if (!call.stdin.includes(text)) {
      throw new Error(`catchup prompt omitted ${JSON.stringify(text)}`);
    }
  }
}

async function assertPiFailures(
  ctx: ScenarioContext,
  mock: CodingAgentMockHandle,
  sessionId: string,
): Promise<void> {
  const cases: [PiResponseVariant, number, string, string][] = [
    ["wrongIdentity", 1, "error", "differs from"],
    ["missingIdentity", 1, "error", "no valid session ID"],
    ["missingSettlement", 1, "error", "before agent_settled"],
    ["aborted", 1, "error", "after an abort"],
    ["assistantError", 1, "error", "Pi provider fixture failure"],
    ["authenticationFailure", 2, "auth_required", "/login <provider>"],
    ["malformedJson", 1, "error", "invalid JSON record"],
    ["malformedIdentity", 1, "error", "no valid session ID"],
    ["malformedSettlement", 1, "error", "aborted boolean"],
  ];
  for (const [variant, exitCode, exitReason, fragment] of cases) {
    mock.queuePiResponse(variant);
    const run = await runAlignfirstCode(ctx, [
      "resume",
      sessionId,
      "--message",
      `Exercise ${variant}.`,
      "--model",
      PI_CONTRACT_MODEL,
    ]);
    assertEqual(run.exitCode, exitCode, `${variant} process exit code`);
    const session = await readSession(ctx, run.stdout);
    assertEqual(requiredFrontmatter(session, "status"), "failed", `${variant} status`);
    assertEqual(requiredFrontmatter(session, "profile"), MOCK_AGENT_PROFILE, `${variant} profile`);
    assertEqual(requiredFrontmatter(session, "agent"), "pi", `${variant} agent`);
    assertEqual(requiredFrontmatter(session, "exitReason"), exitReason, `${variant} exit reason`);
    if (!session.result.includes(fragment)) {
      throw new Error(`${variant} result omitted ${JSON.stringify(fragment)}`);
    }
  }
}

async function assertCodexFailures(
  ctx: ScenarioContext,
  mock: CodingAgentMockHandle,
): Promise<void> {
  await assertCodexFailure(ctx, mock, "turnFailed", 1, "error", "Codex protocol failure");
  await assertCodexFailure(ctx, mock, "malformed", 1, "error", "without a final agent message");
  await assertCodexFailure(ctx, mock, "authenticationFailure", 2, "auth_required", "codex login");
  await assertCodexFailure(ctx, mock, "modelRejection", 1, "error", "not supported");
  await assertCodexFailure(ctx, mock, "nonzeroStderr", 1, "error", "exited unexpectedly");
}

async function assertCodexFailure(
  ctx: ScenarioContext,
  mock: CodingAgentMockHandle,
  variant: Parameters<CodingAgentMockHandle["queueCodexResponse"]>[0],
  exitCode: number,
  exitReason: string,
  resultFragment: string,
): Promise<void> {
  mock.queueCodexResponse(variant);
  const run = await runAlignfirstCode(ctx, [
    "new",
    "--ticket",
    TICKET_ID,
    "--message",
    `Exercise ${variant}.`,
    "--model",
    "terra",
  ]);
  assertEqual(run.exitCode, exitCode, `${variant} process exit code`);
  const session = await readSession(ctx, run.stdout);
  assertEqual(requiredFrontmatter(session, "status"), "failed", `${variant} session status`);
  assertEqual(requiredFrontmatter(session, "ticket"), TICKET_ID, `${variant} ticket`);
  assertEqual(requiredFrontmatter(session, "exitReason"), exitReason, `${variant} exit reason`);
  if (!session.result.toLowerCase().includes(resultFragment.toLowerCase())) {
    throw new Error(`${variant} result does not include ${JSON.stringify(resultFragment)}`);
  }
}

function assertArrayEqual(
  actual: readonly string[] | undefined,
  expected: readonly string[],
  label: string,
): void {
  assertEqual(JSON.stringify(actual), JSON.stringify(expected), label);
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}
