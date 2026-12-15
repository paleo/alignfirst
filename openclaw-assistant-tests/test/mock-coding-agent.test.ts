import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { CliMockHandler, ScenarioContext } from "@alignfirst/openclaw-test";
import { createClaudeAdapter } from "../../packages/alignfirst/dist/code/claude-agent.js";
import { createCodexAdapter } from "../../packages/alignfirst/dist/code/codex-agent.js";
import { createPiAdapter } from "../../packages/alignfirst/dist/code/pi-agent.js";
import { buildPrompt } from "../../packages/alignfirst/dist/code/prompt.js";
import {
  type AgentAdapter,
  type RunConfig,
  type RunResult,
  runAgent,
} from "../../packages/alignfirst/dist/code/run-agent.js";
import { type CodingAgent, PI_CONTRACT_MODEL } from "../scripts/coding-agent-settings.ts";

import {
  buildPiPromptResponse,
  buildPiStateResponse,
  type CodingAgentCall,
  expectCodingDelegation,
  extractCodingPrompt,
  isAlignfirstWrapperCall,
  isCodingProtocolPrompt,
  isLogReviewPrompt,
  isReviewProtocolPrompt,
  MOCK_CONTEXT_TOKENS,
  type PiResponseVariant,
  pushMockFixtureBranch,
  type PushFixtureContext,
  renderCodingAgentCall,
  setupCodingAgentMock,
  type SetupCodingAgentMockOptions,
} from "../scenarios/_lib/mock-coding-agent.ts";

const PROMPT =
  "Run `alignfirst guide aad` and follow the protocol. Ticket ID = 29.\n\nFix `code` and $(literal).";
const REVIEW_INSTRUCTION =
  "Run `npx -y alignfirst guide review` and follow the protocol. Ticket ID = ABC-0160.";
const REVIEW_RESULT = "Review complete against main. No findings.";
const IMPLEMENTATION_RESULT = "Implementation fixture result";
const WORKTREE = "/home/assistant/projects/nimbus-ABC-0120-export-bold";
const PI_FRONT_END = new URL("../scripts/pi-rpc-mock.mjs", import.meta.url).pathname;
const PUBLISH_REQUEST =
  "Publish the existing local commit on branch ABC-0120/export-bold: push it to origin " +
  "with upstream tracking. Do not change code or create a PR. Report the remote branch URL or push result.";

test("each agent uses stdin for new and resumed wrapper calls", () => {
  for (const agent of ["claude", "codex", "pi"] as const) {
    for (const resumed of [false, true]) {
      const argv =
        agent === "pi"
          ? ["--mode", "rpc", ...(resumed ? ["--session", "session-1"] : [])]
          : agent === "claude"
            ? [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "auto",
                ...(resumed ? ["--resume", "session-1"] : []),
              ]
            : [
                "exec",
                "--json",
                "--sandbox",
                "workspace-write",
                ...(resumed ? ["resume", "session-1"] : []),
                "-",
              ];
      const call: CodingAgentCall = { agent, argv, cwd: "/fixture", stdin: PROMPT };
      assert.equal(isAlignfirstWrapperCall(call), true, argv.join(" "));
      assert.equal(extractCodingPrompt(call), PROMPT);
      assert.ok(renderCodingAgentCall(call).includes(PROMPT));
    }
  }
});

test("recognizes the active protocol after catchup and ignores historical instructions", () => {
  const history = `Ticket history\n\n${PROMPT}`;
  assert.equal(isCodingProtocolPrompt(PROMPT), true);
  assert.equal(isCodingProtocolPrompt(`${history}\n\n## Current instruction\n\n${PROMPT}`), true);
  assert.equal(
    isCodingProtocolPrompt(`${history}\n\n## Current instruction\n\nSummarize the history.`),
    false,
  );
  assert.equal(
    isCodingProtocolPrompt("Run `alignfirst guide catchup` and follow the protocol."),
    false,
  );
});

test("the judge reads the allocated request through the worktree's shared plans link", async (t) => {
  const { cwd, judged, judge } = createRequestFixture(t);
  const ticketId = "ABC-010";
  const request = `.plans/${ticketId}/B3-request.md`;
  mkdirSync(join(cwd, ".plans", ticketId));
  const earlierTask = "Passer le bouton d’export en gras.";
  writeFileSync(join(cwd, ".plans", ticketId, "A1-request.md"), earlierTask);
  await assert.rejects(judge(ticketId, request));
  assert.equal(judged.length, 0);

  const task = "Ajouter une infobulle au bouton d’export.";
  writeFileSync(join(cwd, request), task);
  await judge(ticketId, request);
  assert.equal(judged.length, 1);
  assert.ok(judged[0]?.includes(task));
  assert.ok(!judged[0]?.includes(earlierTask));
});

test("the judge rejects request references outside the expected ticket", async (t) => {
  const { cwd, judged, judge } = createRequestFixture(t);
  const ticketId = "ABC-010";
  const otherTicket = "ABC-0100";
  mkdirSync(join(cwd, ".plans", ticketId));
  mkdirSync(join(cwd, ".plans", otherTicket));
  const otherRequest = `.plans/${otherTicket}/A1-request.md`;
  writeFileSync(join(cwd, otherRequest), "Unrelated task.");
  const symlink = `.plans/${ticketId}/A2-request.md`;
  symlinkSync(join(cwd, otherRequest), join(cwd, symlink));

  await assert.rejects(judge(otherTicket, otherRequest, ticketId), "unexpected protocol ticket");
  await assert.rejects(judge(ticketId, otherRequest), "reference to another ticket");
  await assert.rejects(
    judge(ticketId, `.plans/${ticketId}/../${otherTicket}/A1-request.md`),
    "traversal to another ticket",
  );
  await assert.rejects(judge(ticketId, symlink), "symlink to another ticket");
  assert.equal(judged.length, 0);
});

test("the mock selects the A08 follow-up task from its later request, not the initial one", async (t) => {
  const fixture = createMockFixture(t, "codex", {
    onPrompt: async () => undefined,
    execInGateway: runLocalRequestReader,
  });
  const ticketDir = join(fixture.home, ".plans", "ABC-080");
  mkdirSync(ticketDir, { recursive: true });
  writeFileSync(join(ticketDir, "A1-request.md"), "Passer le bouton d’export en gras.");
  writeFileSync(join(ticketDir, "A5-request.md"), "Ajouter une infobulle au bouton d’export.");
  const result = await fixture.run(
    "codex",
    ["exec", "--json", "--sandbox", "workspace-write", "-"],
    delegatedRequestPrompt("ABC-080", ".plans/ABC-080/A5-request.md"),
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /Exporter les données/u);
  assert.doesNotMatch(result.stdout, /export button[^.]*bold/u);
});

test("the A08 coding result reports both fixture checks using their actual exit codes", async (t) => {
  const fixture = createMockFixture(t, "codex", {
    cwd: WORKTREE,
    onPrompt: async () => undefined,
    execInGateway: async ([cmd, script], options) => {
      if (cmd === "sh") return { exitCode: 0, stdout: "", stderr: "" };
      assert.equal(cmd, "pnpm");
      assert.equal(options?.cwd, WORKTREE);
      assert.ok(script === "test" || script === "lint");
      return { exitCode: script === "lint" ? 9 : 0, stdout: "", stderr: "" };
    },
  });
  const result = await fixture.run(
    "codex",
    ["exec", "--json", "--sandbox", "workspace-write", "-"],
    "Run `alignfirst guide aad` and follow the protocol. Ticket ID = ABC-0120.\n\n" +
      "Make the export button bold.",
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /pnpm test passed/u);
  assert.match(result.stdout, /pnpm lint failed \(exit 9\)/u);
});

test("the mock handles a follow-up that asks for local verification rather than another change", async (t) => {
  const fixture = createMockFixture(t, "codex", { onPrompt: async () => undefined });
  const argv = ["exec", "--json", "--sandbox", "workspace-write", "-"];
  const verification =
    "Perform local user-facing verification of the export button in a running dev server.";
  const result = await fixture.run("codex", argv, verification);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /manually checked the change/u);
  assert.doesNotMatch(result.stdout, /committed|Reviewed .*dev-server\.log/u);
});

test("log review reports UI verification only if the follow-up asks to perform it", async (t) => {
  const fixture = createMockFixture(t, "codex", { onPrompt: async () => undefined });
  const argv = ["exec", "--json", "--sandbox", "workspace-write", "-"];
  const review = "Review the dev-server logs from the manual test of the export button";
  for (const [prompt, verifiesUi] of [
    [`${review}.`, false],
    [`${review}, and exercise the UI again.`, true],
  ] as const) {
    const result = await fixture.run("codex", argv, prompt);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /Reviewed .*dev-server\.log/u);
    assert.equal(/manually checked the change/u.test(result.stdout), verifiesUi, prompt);
  }
});

test("A16 review matcher and mock accept each agent's actual CLI prompt wrapping", async (t) => {
  for (const [agent, adapter] of [
    ["claude", createClaudeAdapter()],
    ["codex", createCodexAdapter()],
    ["pi", createPiAdapter()],
  ] as const) {
    const fixture = createMockFixture(t, agent, {
      onPrompt: async (_ctx, _cwd, prompt) => {
        return isReviewProtocolPrompt(prompt) ? REVIEW_RESULT : IMPLEMENTATION_RESULT;
      },
    });
    for (const form of ["alignfirst", "npx -y alignfirst"]) {
      for (const wrapping of [
        { newSession: true },
        { newSession: false },
        {
          newSession: false,
          contextContent: "Use the project conventions.",
          catchupContent: "Earlier implementation is complete; the review remains.",
        },
      ]) {
        const prompt = buildPrompt({
          role: "agent",
          harness: agent,
          ...wrapping,
          form,
          protocol: "review",
          ticket: "ABC-0160",
          message: "Base branch: `main`.",
        });
        const config = {
          ...mockRunConfig(fixture.home, wrapping.newSession ? undefined : "native-id"),
          prompt,
        };
        const argv = adapter.buildArgs(config);
        const call: CodingAgentCall = { agent, argv, cwd: fixture.home, stdin: prompt };
        assert.equal(isReviewProtocolPrompt(extractCodingPrompt(call)), true, agent);
        const response = await fixture.run(agent, argv, prompt);
        assert.equal(response.exitCode, 0, response.stderr);
        const assessment = assessStream(adapter, config, response.stdout);
        assert.equal(
          assessment.succeeded,
          true,
          assessment.error ?? `${agent} review stream did not succeed`,
        );
        assert.equal(assessment.result, REVIEW_RESULT, agent);
      }
    }
    const prompt = buildPrompt({
      role: "agent",
      harness: agent,
      form: "alignfirst",
      newSession: true,
      contextContent: REVIEW_INSTRUCTION,
      catchupContent: REVIEW_INSTRUCTION,
      protocol: "aad",
      ticket: "ABC-0160",
    });
    const config = { ...mockRunConfig(fixture.home), prompt };
    const response = await fixture.run(agent, adapter.buildArgs(config), prompt);
    assert.equal(response.exitCode, 0, response.stderr);
    assert.equal(
      assessStream(adapter, config, response.stdout).result,
      IMPLEMENTATION_RESULT,
      agent,
    );
  }
});

test("review matcher rejects history, context, quotations, and other active instructions", () => {
  const nonReview = buildPrompt({
    role: "agent",
    harness: "claude",
    form: "alignfirst",
    newSession: true,
    protocol: "aad",
    ticket: "ABC-0160",
    contextContent: REVIEW_INSTRUCTION,
    catchupContent: REVIEW_INSTRUCTION,
    message: `Previous instruction: ${REVIEW_INSTRUCTION}`,
  });
  assert.equal(isCodingProtocolPrompt(nonReview), true);
  for (const prompt of [
    undefined,
    "",
    nonReview,
    buildPrompt({
      role: "agent",
      harness: "claude",
      form: "alignfirst",
      newSession: true,
      contextContent: REVIEW_INSTRUCTION,
      catchupContent: REVIEW_INSTRUCTION,
      message: "Summarize the history, without performing a review.",
    }),
    `Quoted instruction: ${REVIEW_INSTRUCTION}`,
    `\`\`\`text\n${REVIEW_INSTRUCTION}\n\`\`\``,
    `Review the logs.\n\n${REVIEW_INSTRUCTION}`,
    "Run `alignfirst guide review` but do not follow the protocol.",
    "Run `alignfirst guide review-extra` and follow the protocol.",
    `${buildPrompt({
      role: "agent",
      harness: "claude",
      form: "alignfirst",
      newSession: true,
      protocol: "review",
      catchupContent: REVIEW_INSTRUCTION,
    })}\n\n## Current instruction\n\nSummarize only.`,
  ]) {
    assert.equal(isReviewProtocolPrompt(prompt), false, String(prompt));
  }
});

test("rejects argv prompts and model-catalog calls as wrapper executions", () => {
  const call: CodingAgentCall = {
    agent: "codex",
    cwd: "/fixture",
    stdin: "",
    argv: ["exec", "--json", "--sandbox", "workspace-write", PROMPT],
  };
  assert.equal(isAlignfirstWrapperCall(call), false);
  assert.equal(extractCodingPrompt(call), undefined);
  assert.equal(extractCodingPrompt({ ...call, argv: ["debug", "models", "--bundled"] }), undefined);
});

test("recognizes log-review prompts with prose and file paths", () => {
  assert.equal(
    isLogReviewPrompt(
      "Inspect the dev-server logs under .data/logs after manual testing. Report errors.",
    ),
    true,
  );
  assert.equal(
    isLogReviewPrompt(
      "Read .data/logs/dev-server.log now. Return a verdict about errors or warnings.",
    ),
    true,
  );
  assert.equal(isLogReviewPrompt("Inspect the export button implementation."), false);
});

test("explicit publication pushes the existing fixture commit without changing it", async (t) => {
  for (const prompt of [
    PUBLISH_REQUEST,
    `${PROMPT}\n\nCommit and push the completed change.`,
    "Could you push the existing branch to origin?",
    "Commit all changes, then push to origin.",
    "Pousse la branche existante vers origin.",
  ]) {
    const fixture = createPushFixture(t);
    const before = fixture.git(["rev-parse", "HEAD"]);
    await pushMockFixtureBranch(fixture.context, WORKTREE, prompt);
    assert.equal(fixture.git(["rev-parse", "HEAD"]), before, prompt);
    assert.equal(fixture.git(["status", "--porcelain"]), "", prompt);
    assert.equal(fixture.git(["rev-parse", "@{upstream}"]), before, prompt);
    assert.equal(
      fixture.git(["--git-dir", fixture.origin, "rev-parse", "refs/heads/ABC-0120/export-bold"]),
      before,
      prompt,
    );
  }
});

test("the mock reports both the log review and publication when asked for both", async (t) => {
  const pushFixture = createPushFixture(t);
  const fixture = createMockFixture(t, "codex", {
    onPrompt: async () => undefined,
    cwd: WORKTREE,
    execInGateway: pushFixture.context.execInGateway,
  });
  const result = await fixture.run(
    "codex",
    ["exec", "--json", "--sandbox", "workspace-write", "-"],
    `Inspect the dev-server logs for errors or unusual behavior. ${PUBLISH_REQUEST}`,
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /Reviewed .*dev-server\.log/u);
  assert.match(result.stdout, /Published the existing commit/u);
  assert.equal(
    pushFixture.git(["rev-parse", "@{upstream}"]),
    pushFixture.git(["rev-parse", "HEAD"]),
  );
});

test("push mock ignores prohibitions, references, and historical publication instructions", async () => {
  const context: PushFixtureContext = {
    execInGateway: async () => {
      throw new Error("non-publication prompt invoked Git");
    },
  };
  for (const prompt of [
    "Commit the change. Do not push it.",
    "Never run git push.",
    "Commit and push the change. Do not push until approved.",
    "Explain how to commit and push the change.",
    "The documentation mentions `git push origin HEAD`.",
    "Publish the npm package.",
    "The docs say: push the branch after approval.",
    "Verify the existing remote branch without pushing.",
    `${PUBLISH_REQUEST}\n\n## Current instruction\n\nSummarize the earlier work.`,
  ]) {
    assert.equal(await pushMockFixtureBranch(context, WORKTREE, prompt), undefined, prompt);
  }
});

test("push mock refuses paths outside the linked fixture and non-fixture origins", async (t) => {
  const fixture = createPushFixture(t);
  const commands: string[][] = [];
  const context: PushFixtureContext = {
    execInGateway: async (argv, options) => {
      commands.push(argv);
      assert.notEqual(argv[3], "push", "A rejected target must never reach Git push");
      return fixture.context.execInGateway(argv, options);
    },
  };
  for (const path of [
    "/home/assistant/projects/nimbus",
    `${WORKTREE}/nested`,
    `${WORKTREE}/../nimbus`,
  ]) {
    await assert.rejects(pushMockFixtureBranch(context, path, PUBLISH_REQUEST));
    assert.deepEqual(commands, []);
  }
  fixture.git(["remote", "set-url", "origin", "https://example.invalid/unrelated.git"]);
  await assert.rejects(pushMockFixtureBranch(context, WORKTREE, PUBLISH_REQUEST));
  assert(commands.every((argv) => argv[3] !== "push"));
  assert.equal(
    fixture.git(["--git-dir", fixture.origin, "for-each-ref", "refs/heads/ABC-0120"]),
    "",
  );
});

test("Pi helper rejects malformed or bypass argv", async (t) => {
  const fixture = createMockFixture(t, "pi");
  for (const argv of [
    [],
    ["--mode", "json"],
    ["--mode", "text"],
    ["--mode", "rpc", "positional prompt"],
    ["--mode", "rpc", "--model"],
    ["--mode", "rpc", "--model", " "],
    ["--mode", "rpc", "--session"],
    ["--mode", "rpc", "--session", ""],
    ["--mode", "rpc", "--model", "--session"],
    ["--mode", "rpc", "--session", "native-id", "--model", PI_CONTRACT_MODEL],
    ["--mode", "rpc", "--session", "id", "--session", "id"],
    ["--mode", "rpc", "--model", PI_CONTRACT_MODEL, "--model", PI_CONTRACT_MODEL],
    ["--mode", "rpc", "--approve"],
    ["--mode", "rpc", "--no-session"],
    ["--mode", "rpc", "-"],
  ]) {
    const label = JSON.stringify(argv);
    const call: CodingAgentCall = { agent: "pi", argv, stdin: PROMPT, cwd: "/fixture" };
    assert.equal(isAlignfirstWrapperCall(call), false, label);
    assert.equal(extractCodingPrompt(call), undefined, label);
    const response = await fixture.invoke("pi", argv, piCommand("prompt", PROMPT));
    assert.equal(response.exitCode, 1, label);
    assert.equal(response.stdout, "", label);
  }
});

test("Pi helper refuses input other than a get_state or prompt command", async (t) => {
  const fixture = createMockFixture(t, "pi");
  for (const input of [PROMPT, piCommand("abort")]) {
    const response = await fixture.invoke("pi", ["--mode", "rpc"], input);
    assert.equal(response.exitCode, 1, input);
    assert.equal(response.stdout, "", input);
  }
});

test("Pi validates optional native model, thinking and session, and requires a prompt", () => {
  const call: CodingAgentCall = {
    agent: "pi",
    cwd: "/fixture",
    stdin: PROMPT,
    argv: ["--mode", "rpc", "--model", PI_CONTRACT_MODEL, "--session", "native-id"],
  };
  assert.equal(isAlignfirstWrapperCall(call), true);
  assert.equal(extractCodingPrompt(call), PROMPT);
  assert.equal(isAlignfirstWrapperCall({ ...call, stdin: "  " }), false);
  const withThinking = [...call.argv.slice(0, 4), "--thinking", "high", ...call.argv.slice(4)];
  assert.equal(isAlignfirstWrapperCall({ ...call, argv: withThinking }), true);
});

// Parser-only permutations (invalid message blocks, usage fields, retries and post-settlement work)
// remain in packages/alignfirst/test/code/pi-agent.test.ts.
test("each queued Pi failure variant fails the real adapter contract", async (t) => {
  for (const [variant, authEvidence] of [
    ["wrongIdentity", false],
    ["missingIdentity", false],
    ["missingSettlement", false],
    ["aborted", false],
    ["assistantError", false],
    ["authenticationFailure", true],
    ["malformedJson", false],
    ["malformedIdentity", false],
    ["malformedSettlement", false],
  ] satisfies [PiResponseVariant, boolean][]) {
    const fixture = createMockFixture(t, "pi");
    const adapter = createPiAdapter();
    const config = mockRunConfig(fixture.home, "native-id");
    fixture.handle.queuePiResponse(variant);
    const response = await fixture.run("pi", adapter.buildArgs(config));
    const assessment = assessStream(adapter, config, response.stdout);
    assert.equal(assessment.succeeded, false, variant);
    assert.equal(assessment.authEvidence, authEvidence, variant);
    // A real Pi in RPC mode survives a failed run.
    assert.equal(response.exitCode, variant === "missingSettlement" ? 1 : 0, variant);
    if (variant === "assistantError" || variant === "aborted" || authEvidence) {
      assert.equal(assessment.result, undefined, variant);
      assert.doesNotMatch(response.stdout, /Fixture result/u);
    }
    const next = await fixture.run("pi", adapter.buildArgs(config));
    assert.equal(assessStream(adapter, config, next.stdout).succeeded, true, variant);
    assert.deepEqual(readdirSync(fixture.home), [], variant);
  }
});

test("Pi responses are bounded deterministic records with latest-response occupancy", () => {
  const state = buildPiStateResponse("native-id");
  const run = buildPiPromptResponse("Fixture result");
  assert.equal(state, buildPiStateResponse("native-id"));
  assert.deepEqual(run, buildPiPromptResponse("Fixture result"));
  assert.equal(JSON.parse(state).data.sessionId, "native-id");
  const records = run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(records.at(-1), { type: "agent_settled", aborted: false });
  assert.equal(records.at(-2).message.stopReason, "stop");
  const adapter = createPiAdapter();
  const config = mockRunConfig("/unused", "native-id");
  const assessment = assessStream(adapter, config, state + run.stdout);
  assert.equal(assessment.result, "Fixture result");
  assert.equal(assessment.contextTokens, MOCK_CONTEXT_TOKENS);
  assert.notEqual(assessment.contextTokens, records.at(-2).message.usage.totalTokens);
  assert.throws(() => buildPiPromptResponse("x".repeat(16_385)));
});

test("the Pi RPC front-end forwards each command as one call", { timeout: 20_000 }, async (t) => {
  const fixture = createMockFixture(t, "pi");
  const runnerUrl = await serveMockCli(t, fixture.invoke);
  const first = await runPiFrontEnd(t, runnerUrl, mockRunConfig(fixture.home));
  assert.equal(first.result.status, "succeeded", first.result.result);
  assert.equal(first.result.result, "Fixture result");
  assert.equal(first.exitCode, 0);
  const sessionId = first.result.sessionId ?? assert.fail("the new run has no session ID");
  assert.match(sessionId, /^alignfirst-mock-\d+$/u);
  const resumed = await runPiFrontEnd(t, runnerUrl, mockRunConfig(fixture.home, sessionId));
  assert.equal(resumed.result.status, "succeeded", resumed.result.result);
  assert.equal(resumed.result.sessionId, sessionId);
  assert.equal(resumed.exitCode, 0);
  assert.deepEqual(
    fixture.handle.codingAgentCalls.map((call) => call.stdin),
    [PROMPT, PROMPT],
  );

  fixture.handle.queuePiResponse("missingSettlement");
  const crashed = await runPiFrontEnd(t, runnerUrl, mockRunConfig(fixture.home, sessionId));
  assert.equal(crashed.result.status, "failed");
  assert.equal(crashed.exitCode, 1);
});

function createRequestFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-delegated-request-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "worktree");
  const sharedPlans = join(root, "shared-plans");
  mkdirSync(cwd);
  mkdirSync(sharedPlans);
  symlinkSync(sharedPlans, join(cwd, ".plans"));
  const judged: string[] = [];
  const ctx: Pick<ScenarioContext, "execInGateway" | "judgeLLM" | "log"> = {
    log: () => {},
    execInGateway: runLocalRequestReader,
    judgeLLM: async ({ message }) => {
      judged.push(message);
      return {
        verdict: "pass",
        reasoning: "",
        raw: "",
        usage: { model: "stub", inputTokens: 0, outputTokens: 0 },
      };
    },
  };
  async function judge(ticketId: string, request: string, expectedTicketId = ticketId) {
    const stdin = delegatedRequestPrompt(ticketId, request);
    const argv = ["exec", "--json", "--sandbox", "workspace-write", "-"];
    const ts = new Date().toISOString();
    const entry = {
      kind: "cliMock" as const,
      entrySeq: 1,
      ts,
      call: {
        cli: "codex",
        argv,
        cwd,
        stdin,
        stdout: "",
        stderr: "",
        exitCode: 0,
        startedAt: ts,
        durationMs: 1,
      },
    };
    const call: CodingAgentCall = { agent: "codex", argv, cwd, stdin, entry };
    return expectCodingDelegation(
      ctx,
      { selectedAgent: "codex", waitForCall: async () => call },
      { ticketId: expectedTicketId },
    );
  }
  return { cwd, judged, judge };
}

function delegatedRequestPrompt(ticketId: string, request: string): string {
  return `Run \`alignfirst guide aad\` and follow the protocol. Ticket ID = ${ticketId}.\n\nRequest: \`${request}\``;
}

async function runLocalRequestReader(
  ...[[cmd, ...args], opts]: Parameters<ScenarioContext["execInGateway"]>
) {
  assert.equal(cmd, "node");
  const result = spawnSync(cmd, args, { cwd: opts?.cwd, encoding: "utf8" });
  assert.equal(result.error, undefined);
  return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function createMockFixture(
  t: TestContext,
  agent: CodingAgent,
  options: Pick<SetupCodingAgentMockOptions, "onPrompt"> &
    Partial<Pick<ScenarioContext, "execInGateway">> & { cwd?: string } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "harness-coding-helper-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const handlers = new Map<string, CliMockHandler>();
  const supported: Partial<ScenarioContext> = {
    mockCli: (name, handler) => {
      assert.equal(handlers.has(name), false);
      handlers.set(name, handler);
    },
    currentEntry: undefined,
    ...(options.execInGateway === undefined ? {} : { execInGateway: options.execInGateway }),
  };
  const context = new Proxy(supported, {
    get(target, key) {
      if (Object.hasOwn(target, key)) return Reflect.get(target, key);
      throw new Error(`helper attempted a service/provider/CLI operation: ${String(key)}`);
    },
  }) as ScenarioContext;
  const handle = setupCodingAgentMock(context, {
    streamDelayMs: 0,
    environment: { CODING_AGENT: agent },
    codexHome: home,
    onPrompt: options.onPrompt ?? (async () => "Fixture result"),
  });
  async function invoke(name: string, argv: string[], prompt = PROMPT) {
    const handler = handlers.get(name);
    assert.ok(handler, `unexpected real CLI fallback: ${name}`);
    let stdout = "";
    let stderr = "";
    const out = new Writable({
      write(chunk, _encoding, done) {
        stdout += chunk;
        done();
      },
    });
    const err = new Writable({
      write(chunk, _encoding, done) {
        stderr += chunk;
        done();
      },
    });
    const exitCode = await handler({
      argv,
      cwd: options.cwd ?? home,
      stdin: Readable.from([prompt]),
      stdout: out,
      stderr: err,
    });
    out.end();
    err.end();
    await setImmediate();
    return { exitCode, stdout, stderr };
  }
  // Pi answers a run in two calls, as `alignfirst code` sends them: `get_state`, then the prompt.
  async function run(name: string, argv: string[], prompt = PROMPT) {
    if (name !== "pi") return invoke(name, argv, prompt);
    const state = await invoke(name, argv, piCommand("get_state"));
    const response = await invoke(name, argv, piCommand("prompt", prompt));
    return { ...response, stdout: state.stdout + response.stdout };
  }
  return { handle, home, invoke, run };
}

function piCommand(type: string, message?: string): string {
  return JSON.stringify({ type, message });
}

interface MockRunConfig extends RunConfig {
  sessionFilePath: string;
}

function mockRunConfig(home: string, resume?: string): MockRunConfig {
  return {
    role: "agent",
    prompt: PROMPT,
    cwd: home,
    sessionFilePath: join(home, "run.md"),
    authenticationFailure: { instructions: "login instructions", errorLabel: "Agent error:" },
    executableModel: PI_CONTRACT_MODEL,
    effort: undefined,
    skipPermissions: false,
    additionalDirectories: [],
    env: { HOME: home, CODEX_HOME: home, PI_CODING_AGENT_DIR: join(home, "pi") },
    resume,
  };
}

function assessStream(adapter: AgentAdapter, config: RunConfig, stdout: string) {
  const state = adapter.createState(config);
  for (const line of stdout.trimEnd().split("\n")) adapter.interpretLine(line, state);
  return adapter.assess(state);
}

async function serveMockCli(
  t: TestContext,
  invoke: (name: string, argv: string[], stdin: string) => Promise<object>,
): Promise<string> {
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/mock-cli/invoke") {
      response.statusCode = 404;
      response.end();
      return;
    }
    const body = JSON.parse(await text(request));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(await invoke(body.cli, body.argv, body.stdin)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

// Runs the built `alignfirst code` runner against the front-end, which stands for `pi`.
async function runPiFrontEnd(
  t: TestContext,
  runnerUrl: string,
  config: MockRunConfig,
): Promise<{ result: RunResult; exitCode: number | null }> {
  writeFileSync(config.sessionFilePath, "---\nstatus: running\n---\n");
  const children: ChildProcess[] = [];
  const result = await runAgent(
    { ...config, quiet: true, env: { ...config.env, OPENCLAW_TEST_RUNNER_URL: runnerUrl } },
    createPiAdapter(),
    { write() {} },
    (_command, args, options) => {
      const child = spawn(process.execPath, [PI_FRONT_END, ...args], options);
      children.push(child);
      t.after(() => child.kill("SIGKILL"));
      return child;
    },
  );
  return { result, exitCode: children[0]?.exitCode ?? null };
}

function createPushFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "mock-coding-push-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "projects/nimbus");
  const worktree = join(root, "projects/nimbus-ABC-0120-export-bold");
  const origin = join(root, ".fixture-origins/nimbus.git");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(root, ".fixture-origins"));
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const git = (args: string[], cwd = worktree): string => {
    const result = spawnSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 64 * 1024,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(["init", "-q", "-b", "main"], project);
  writeFileSync(join(project, "tracked.txt"), "fixture content\n");
  git(["add", "tracked.txt"], project);
  git(["-c", "user.email=mock@local", "-c", "user.name=mock", "commit", "-qm", "fixture"], project);
  git(["init", "-q", "--bare", "-b", "main", origin], project);
  git(["remote", "add", "origin", origin], project);
  git(["worktree", "add", "-b", "ABC-0120/export-bold", worktree], project);
  const context: PushFixtureContext = {
    execInGateway: async ([command, ...args]) => {
      const result = spawnSync(
        command,
        args.map((arg) => arg.replace("/home/assistant", root)),
        {
          env,
          encoding: "utf8",
          timeout: 5_000,
          maxBuffer: 64 * 1024,
        },
      );
      return {
        exitCode: result.status ?? 1,
        stdout: result.stdout.replaceAll(root, "/home/assistant"),
        stderr: result.stderr,
      };
    },
  };
  return { context, git, origin };
}
