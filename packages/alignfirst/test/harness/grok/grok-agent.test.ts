import { describe, expect, it } from "vitest";

import type { RunConfig } from "../../../src/harness/agent-adapter.js";
import { createGrokAdapter } from "../../../src/harness/grok/grok-agent.js";

const adapter = createGrokAdapter();
const BASE: RunConfig = {
  role: "agent",
  executable: "grok",
  prompt: "Do the thing.",
  authenticationFailure: { instructions: "login instructions", errorLabel: "Agent error:" },
  cwd: "/project",
  executableModel: undefined,
  effort: undefined,
  skipPermissions: false,
  additionalDirectories: [],
  env: {},
};
const START = [
  "-p",
  "--verbatim",
  "--output-format",
  "streaming-messages-json",
  "--background-wait-timeout",
  "31536000",
];
const AUTO = ["--permission-mode", "auto"];
const MODEL = ["--model", "grok-4.7", "--effort", "high"];

describe("Grok Build argv", () => {
  it.each<[string, Partial<RunConfig>, string[]]>([
    [
      "new session with additional folders",
      {
        additionalDirectories: ["/companions/project", "/other"],
        executableModel: "grok-4.7",
        effort: "high",
      },
      [...AUTO, "--add-dir", "/companions/project", "--add-dir", "/other", ...MODEL],
    ],
    ["bypass", { skipPermissions: true }, ["--always-approve"]],
    [
      "resume without re-adding any folders",
      {
        resume: "session-1",
        additionalDirectories: ["/companions/project"],
        executableModel: "grok-4.7",
        effort: "high",
      },
      [...AUTO, "--resume", "session-1", ...MODEL],
    ],
    [
      "restricted run ignoring bypass",
      { skipPermissions: true, restrictTools: true },
      [
        ...AUTO,
        "--no-subagents",
        "--disable-web-search",
        "--no-memory",
        "--deny",
        "Bash",
        "--deny",
        "Read",
        "--deny",
        "Edit",
        "--deny",
        "Write",
        "--deny",
        "Grep",
        "--deny",
        "WebFetch",
        "--deny",
        "MCPTool",
      ],
    ],
  ])("passes the native arguments for %s", (_name, config, options) => {
    expect(adapter.buildArgs({ ...BASE, ...config })).toEqual([...START, ...options]);
  });
});

describe("Grok Build stream", () => {
  it("keeps the joined response once without treating cumulative usage as occupancy", () => {
    const state = adapter.createState(BASE);
    const turn = message("assistant", { type: "text", text: "Launched." });
    const response = " Launched.\n\nAwake.\n";
    for (const event of [
      init("session-1"),
      turn,
      turn,
      message("assistant", { type: "text", text: "Awake." }),
      result({ result: response, usage: { input_tokens: 100, output_tokens: 30 } }),
    ]) {
      adapter.interpretLine(JSON.stringify(event), state);
    }
    expect(state.earlierResults).toEqual([]);
    expect(state.resultComplete).toBe(true);
    const assessment = adapter.assess(state);
    expect(assessment).toMatchObject({ succeeded: true, sessionId: "session-1", result: response });
    expect(assessment.contextTokens).toBeUndefined();
    expect(assessment.contextTokensError).toBe(state.contextTokensError);
    expect(state.contextTokensError).toBeDefined();
  });

  it("renders the init and tool exchange without exposing thinking", () => {
    const state = adapter.createState(BASE);
    const content = '{"output_for_prompt":"yes"}';
    const events = [
      init("session-1"),
      message(
        "assistant",
        { type: "thinking", thinking: "private" },
        { type: "text", text: "Checking." },
        {
          type: "tool_use",
          id: "call\none",
          name: "run_terminal_command",
          input: { command: "printf yes" },
        },
      ),
      message("user", { type: "tool_result", tool_use_id: "call\none", content }),
    ];
    expect(events.map((event) => adapter.interpretLine(JSON.stringify(event), state))).toEqual([
      "[init] session session-1",
      'Checking.\n[tool: run_terminal_command] {"command":"printf yes"}',
      `[tool result] ${content}`,
    ]);
  });

  it.each([
    ["no native identity", [result({ session_id: "", result: "Done." })], true],
    [
      "an incomplete stream",
      [init("session-1"), message("assistant", { type: "text", text: "Partial text" })],
      false,
    ],
    ["a blank response", [init("session-1"), result({ result: " \n" })], false],
    [
      "a result with no success flag",
      [init("session-1"), result({ is_error: undefined, result: "Done." })],
      false,
    ],
  ])("cannot succeed with %s", (_name, events, missingIdentity) => {
    const state = adapter.createState(BASE);
    for (const event of events) adapter.interpretLine(JSON.stringify(event), state);
    const assessment = adapter.assess(state);
    expect(assessment.succeeded).toBe(false);
    if (missingIdentity) {
      expect(assessment.sessionId).toBeUndefined();
      expect(assessment.error).toBeDefined();
    } else {
      expect(assessment.result).toBeUndefined();
      expect(state.resultComplete).not.toBe(true);
    }
  });

  it("keeps a wrong resumed identity as the failure even if the result reports the requested ID", () => {
    const state = adapter.createState({ ...BASE, resume: "session-1" });
    adapter.interpretLine(JSON.stringify(init("other-session")), state);
    const failure = state.identityFailure;
    adapter.interpretLine(JSON.stringify(result({ result: "Done." })), state);
    expect(failure).toBeDefined();
    expect(adapter.assess(state)).toMatchObject({ succeeded: false, error: failure });
  });
});

describe("Grok Build authentication", () => {
  it.each([
    [["No session found with ID: old.", "Select another session."], false],
    [["Couldn't create session.", "Not signed in.\nRun grok login."], true],
  ])("preserves blank-ID errors %j with auth evidence %s", (errors, authEvidence) => {
    const state = adapter.createState({ ...BASE, resume: "old" });
    adapter.interpretLine(JSON.stringify(init("")), state);
    adapter.interpretLine(
      JSON.stringify(result({ session_id: "", is_error: true, errors })),
      state,
    );
    expect(state.identityFailure).toBeUndefined();
    expect(adapter.assess(state)).toMatchObject({
      succeeded: false,
      sessionId: undefined,
      authEvidence,
      error: errors.join("\n"),
    });
  });

  it.each([
    ["Not signed in.\nRun grok login.", true],
    ["A warning.\nError: Not signed in.", true],
    ["Model error: expected 'Not signed in'", false],
  ])("recognizes anchored stderr evidence in %j: %s", (stderr, authEvidence) => {
    expect(adapter.isAuthenticationError(stderr)).toBe(authEvidence);
  });
});

function init(sessionId: string): object {
  return { type: "system", subtype: "init", session_id: sessionId };
}

function message(type: string, ...content: object[]): object {
  return { type, message: { content }, session_id: "session-1" };
}

function result(fields: object): object {
  return { type: "result", is_error: false, session_id: "session-1", ...fields };
}
