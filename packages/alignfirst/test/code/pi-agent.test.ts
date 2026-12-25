import { afterEach, describe, expect, it, vi } from "vitest";

import { createPiAdapter } from "../../src/code/pi-agent.js";
import type { RunConfig } from "../../src/code/run-agent.js";

const BASE: RunConfig = {
  role: "agent",
  prompt: "literal prompt",
  sessionFilePath: "/tmp/run.md",
  authenticationFailure: { instructions: "login instructions", errorLabel: "Agent error:" },
  cwd: "/project",
  executableModel: undefined,
  effort: undefined,
  skipPermissions: false,
  additionalDirectories: [],
  env: {},
};
const STATE = identity("session-1");
const USAGE = { input: 100, output: 20, cacheRead: 300, cacheWrite: 40 };
const CHATGPT_SHARING_LIMIT =
  "The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try " +
  "again after their usage limit resets or use an API key instead.";

function identity(sessionId: string) {
  return {
    id: "state",
    type: "response",
    command: "get_state",
    success: true,
    data: { sessionId },
  };
}

function status(running: number, ended: number) {
  return {
    type: "extension_ui_request",
    id: "status",
    method: "setStatus",
    statusKey: "jobs",
    statusText: JSON.stringify({ running, ended }),
  };
}

function fixture(config: RunConfig = BASE) {
  const adapter = createPiAdapter();
  const state = adapter.createState(config);
  const drive = adapter.drive?.(config, state);
  if (drive === undefined) throw new Error("The Pi adapter drives stdin.");
  const emit = (event: unknown) => adapter.interpretLine(JSON.stringify(event), state);
  const message = (stopReason = "stop", text = "final answer", extra: object = {}) =>
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason,
        content: [{ type: "text", text }],
        usage: USAGE,
        ...extra,
      },
    });
  const settle = (aborted = false) => emit({ type: "agent_settled", aborted });
  const assess = () => adapter.assess(state);
  // The commands written to Pi since the last call, and whether stdin ends.
  const input = () => {
    const next = drive.next();
    const lines = next?.write?.split("\n").slice(0, -1) ?? [];
    return { commands: lines.map((line) => JSON.parse(line)), end: next?.end === true };
  };
  return { adapter, state, drive, emit, message, settle, assess, input };
}

// What Pi 1.11.0 sends in RPC mode when a provider refuses a request, captured from the installed Pi
// against a local stub.
function refusal(errorMessage: string) {
  const message = {
    role: "assistant",
    content: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  };
  const refused = { ...message, stopReason: "error", errorMessage };
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { ...message, stopReason: "pending" } },
    { type: "message_end", message: refused },
    { type: "turn_end", message: refused, toolResults: [] },
    { type: "agent_end", messages: [refused], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("pi adapter", () => {
  it("builds new and exact resume argv without permission, trust or directory flags", () => {
    const { adapter } = fixture();
    expect(adapter.buildArgs(BASE)).toEqual(["--mode", "rpc"]);
    expect(
      adapter.buildArgs({
        ...BASE,
        resume: "full-session-id",
        executableModel: "provider/model:low",
        effort: "high",
        skipPermissions: true,
        additionalDirectories: ["/companion"],
      }),
    ).toEqual([
      "--mode",
      "rpc",
      "--model",
      "provider/model:low",
      "--thinking",
      "high",
      "--session",
      "full-session-id",
    ]);
  });

  it("renders authoritative text once, concise tools and the final meaningful message", () => {
    const f = fixture();
    f.emit(STATE);
    expect(
      f.emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "partial" },
      }),
    ).toBeUndefined();
    expect(f.message("toolUse", "Checking the files")).toBe("Checking the files");
    expect(
      f.emit({
        type: "tool_execution_start",
        toolCallId: "t",
        toolName: "read",
        args: { path: "secret" },
      }),
    ).not.toContain("secret");
    expect(
      f.emit({
        type: "tool_execution_end",
        toolName: "read",
        isError: true,
        result: { text: "private tool output" },
      }),
    ).not.toContain("private tool output");
    expect(f.message()).toBe("final answer");
    f.emit({ type: "future_event", detail: true });
    f.emit({ type: "agent_end", messages: [], willRetry: false });
    expect(f.assess().succeeded).toBe(false);
    f.settle();
    expect(f.assess()).toMatchObject({
      succeeded: true,
      sessionId: "session-1",
      result: "final answer",
    });
  });

  it.each([
    ["a new session", undefined, STATE],
    ["the exact resumed session", "session-1", STATE],
  ])("sends the prompt once Pi reports %s", (_name, resume, response) => {
    const f = fixture({ ...BASE, resume });
    expect(JSON.parse(f.drive.opening)).toMatchObject({ type: "get_state" });
    expect(f.input().commands).toEqual([]);
    f.emit(response);
    expect(f.input()).toEqual({
      commands: [expect.objectContaining({ type: "prompt", message: "literal prompt" })],
      end: false,
    });
    f.message();
    f.settle();
    expect(f.assess()).toMatchObject({ succeeded: true, sessionId: "session-1" });
  });

  it.each([
    ["a different resumed session", "session-1", identity("forked-id")],
    ["an invalid session ID", undefined, identity("not a session id")],
    ["a refused get_state", undefined, { type: "response", command: "get_state", success: false }],
  ])("fails without sending the prompt on %s", (_name, resume, response) => {
    const f = fixture({ ...BASE, resume });
    f.emit(response);
    expect(f.input()).toEqual({ commands: [], end: true });
    expect(f.assess()).toMatchObject({ succeeded: false, sessionId: undefined });
    expect(f.assess().error).toBeDefined();
  });

  it.each([
    [
      "a missing credential",
      { success: false, error: "No API key found for example.\n\nUse /login." },
      true,
    ],
    ["another refusal", { success: false, error: "Agent is already processing." }, false],
    ["a command that handled it", { success: true, data: { disposition: "handled" } }, false],
  ])("fails a prompt refused for %s and ends stdin", (_name, response, authEvidence) => {
    const f = fixture();
    f.emit(STATE);
    f.input();
    f.emit({ id: "prompt", type: "response", command: "prompt", ...response });
    expect(f.input()).toEqual({ commands: [], end: true });
    expect(f.assess()).toMatchObject({ succeeded: false, authEvidence });
    if ("error" in response) expect(f.assess().error).toBe(response.error);
  });

  it("cancels a dialog request", () => {
    const f = fixture();
    f.emit(STATE);
    f.input();
    f.emit({ type: "extension_ui_request", id: "dialog-1", method: "confirm", title: "Sure?" });
    expect(f.input()).toEqual({
      commands: [{ type: "extension_ui_response", id: "dialog-1", cancelled: true }],
      end: false,
    });
  });

  // Pi reads stdin only after its startup handlers: the runner must stop it.
  it("stops Pi on a dialog opened before its identity", () => {
    const f = fixture();
    f.emit({ type: "extension_ui_request", id: "dialog-1", method: "confirm", title: "Sure?" });
    expect(f.input().commands).toEqual([]);
    expect(f.state.identityFailure).toBeDefined();
    expect(f.assess().succeeded).toBe(false);
  });

  it("ends stdin at the first settlement without any status record", () => {
    const f = fixture();
    f.emit(STATE);
    f.input();
    f.message();
    f.settle();
    expect(f.input()).toEqual({ commands: [], end: true });
    expect(f.assess()).toMatchObject({ succeeded: true, wakeCapped: false });
  });

  it("waits for running jobs, then sends one wake prompt once they ended", () => {
    const f = fixture();
    f.emit(STATE);
    f.input();
    f.emit({ type: "agent_start" });
    f.emit(status(1, 0));
    f.message();
    f.settle();
    expect(f.input()).toEqual({ commands: [], end: false });
    expect(f.emit(status(0, 1))).toBeDefined();
    expect(f.input()).toEqual({
      commands: [expect.objectContaining({ type: "prompt" })],
      end: false,
    });
  });

  // A dispatcher keeps `watch next` running: the exit of an assistant must still reach it.
  it.each([
    [1, "assistant"],
    [0, "agent"],
  ] as const)("sends %i wake prompt to an %s when a job ended and another runs", (wakes, role) => {
    const f = fixture({ ...BASE, role });
    f.emit(STATE);
    f.input();
    f.emit({ type: "agent_start" });
    f.emit(status(2, 0));
    f.message();
    f.settle();
    f.emit(status(1, 1));
    expect(f.input().commands).toHaveLength(wakes);
  });

  it.each([
    [1, true],
    [0, false],
  ])("ends stdin after the last wake turn with %i ended job", (ended, wakeCapped) => {
    const f = fixture();
    f.emit(STATE);
    let wakes = 0;
    for (let run = 0; run <= 10; ++run) {
      f.emit({ type: "agent_start" });
      f.emit(status(0, run < 10 ? 1 : ended));
      f.message();
      f.settle();
      const { commands, end } = f.input();
      wakes += commands.filter((command) => command.id !== "prompt").length;
      expect(end).toBe(run === 10);
    }
    expect(wakes).toBe(10);
    expect(f.assess()).toMatchObject({ succeeded: true, wakeCapped });
  });

  // An assistant waits on its background runs for hours: a cap would end it mid-task.
  it("takes an eleventh wake turn for an assistant and ends without a cap", () => {
    const f = fixture({ ...BASE, role: "assistant" });
    f.emit(STATE);
    let wakes = 0;
    for (let run = 0; run <= 11; ++run) {
      f.emit({ type: "agent_start" });
      f.emit(status(0, run < 11 ? 1 : 0));
      f.message();
      f.settle();
      const { commands, end } = f.input();
      wakes += commands.filter((command) => command.id !== "prompt").length;
      expect(end).toBe(run === 11);
    }
    expect(wakes).toBe(11);
    expect(f.assess()).toMatchObject({ succeeded: true, wakeCapped: false });
  });

  it("ends stdin on an invalid JSON record", () => {
    const f = fixture();
    f.emit(STATE);
    f.input();
    f.adapter.interpretLine("{", f.state);
    expect(f.input().end).toBe(true);
  });

  it.each(["error", "toolUse"])(
    "fails a settled final %s even after an earlier good answer",
    (reason) => {
      const f = fixture();
      f.emit(STATE);
      f.message();
      f.message(reason, "partial result");
      f.settle();
      expect(f.assess().succeeded).toBe(false);
      expect(f.assess().error).toContain(reason);
    },
  );

  it("requires a nonblank final result rather than reusing earlier commentary", () => {
    const f = fixture();
    f.emit(STATE);
    f.message();
    f.message("stop", " \n ");
    f.settle();
    expect(f.assess()).toMatchObject({ succeeded: false, result: undefined });
  });

  it("rejects settled abort and later activity without a new settlement", () => {
    const f = fixture();
    f.emit(STATE);
    f.message();
    f.settle(true);
    expect(f.assess().succeeded).toBe(false);
    f.settle();
    expect(f.assess().succeeded).toBe(true);
    f.emit({ type: "agent_start" });
    expect(f.assess().succeeded).toBe(false);
  });

  it("requires a fresh authoritative assistant after new work starts", () => {
    const event = { type: "turn_start" };
    const f = fixture();
    f.emit(STATE);
    f.message();
    f.settle();
    f.emit(event);
    f.settle();
    expect(f.assess().succeeded).toBe(false);
    expect(f.assess().result).toBeUndefined();
    expect(f.state.earlierResults).toEqual(["final answer"]);
  });

  it("keeps completed responses across follow-up tool work without duplicating reset boundaries", () => {
    const f = fixture();
    f.emit(STATE);
    f.message();
    f.emit({ type: "turn_start" });
    f.emit({ type: "message_start", message: { role: "assistant" } });
    f.message("toolUse", "intermediate tool commentary");
    f.emit({ type: "turn_start" });
    f.emit({ type: "message_start", message: { role: "assistant" } });
    f.message("stop", "Acknowledged.");
    f.settle();
    expect(f.state.earlierResults).toEqual(["final answer"]);
    expect(f.assess()).toMatchObject({ succeeded: true, result: "Acknowledged." });
  });

  it("recovers intermediate provider errors and failed retry evidence with a later settled answer", () => {
    const f = fixture();
    f.emit(STATE);
    f.message("error", "", { errorMessage: "No API key found for example." });
    f.emit({ type: "agent_end", willRetry: true });
    f.emit({ type: "auto_retry_start", attempt: 1 });
    f.emit({ type: "auto_retry_end", success: false, finalError: "temporarily unavailable" });
    f.message();
    f.settle();
    expect(f.assess()).toMatchObject({ succeeded: true, authEvidence: false, error: undefined });
    expect(f.state.earlierResults).toEqual([]);
  });

  it.each(["missing settlement", "invalid JSON", "invalid content", "unknown stop reason"])(
    "fails incomplete or invalid required records: %s",
    (problem) => {
      const f = fixture();
      f.emit(STATE);
      f.message();
      if (problem === "invalid JSON") f.adapter.interpretLine("{", f.state);
      if (problem === "invalid content")
        f.message("stop", "", { content: [{ type: "text", text: 3 }] });
      if (problem === "unknown stop reason") f.message("futureReason");
      if (problem !== "missing settlement") f.settle();
      expect(f.assess().succeeded).toBe(false);
      expect(f.assess().error).toBeDefined();
    },
  );

  it("classifies a recognized credential failure in the failed assistant channel", () => {
    const errorMessage = "No API key found for example.";
    const f = fixture();
    f.emit(STATE);
    f.message("error", "", { errorMessage });
    f.settle();
    expect(f.assess()).toMatchObject({ succeeded: false, authEvidence: true });
    expect(f.adapter.isAuthenticationError(errorMessage)).toBe(true);
  });

  // An unrecognized limit ends a dispatcher after its three retries.
  it.each([
    ["the code", `subscription_sharing_usage_limit_exceeded: ${CHATGPT_SHARING_LIMIT}\nCheck it.`],
    ["the sentence alone", CHATGPT_SHARING_LIMIT],
    ["the Codex login", "Codex error: The usage limit has been reached"],
  ])("recognizes a ChatGPT limit by %s", (_name, errorMessage) => {
    const f = fixture();
    for (const event of [STATE, ...refusal(errorMessage)]) f.emit(event);
    expect(f.assess()).toMatchObject({ succeeded: false, usageLimit: {} });
  });

  it("gives the reset of a ChatGPT limit that Pi announces in minutes", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const f = fixture();
    const errorMessage = "You have hit your ChatGPT usage limit (pro plan). Try again in ~90 min.";
    for (const event of [STATE, ...refusal(errorMessage)]) f.emit(event);
    expect(f.assess().usageLimit).toEqual({ resetsAt: new Date("2026-01-01T01:30:00Z") });
  });

  // A false limit that every probe confirms holds the work for 35 days.
  it.each([
    ["any other 429 of the Codex login", "You have hit your ChatGPT usage limit."],
    ["an account without credit", 'OpenAI API error (429): {"code":"insufficient_quota"}'],
    ["a short rate limit", '429 {"type":"error","error":{"type":"rate_limit_error"}}'],
  ])("takes %s for a plain failure", (_name, errorMessage) => {
    const f = fixture();
    for (const event of [STATE, ...refusal(errorMessage)]) f.emit(event);
    expect(f.assess()).toMatchObject({ succeeded: false, error: errorMessage });
    expect(f.assess().usageLimit).toBeUndefined();
  });

  it("forgets a limit once a later request fails for another reason", () => {
    const f = fixture();
    for (const event of [STATE, ...refusal(CHATGPT_SHARING_LIMIT)]) f.emit(event);
    for (const event of refusal("fetch failed")) f.emit(event);
    expect(f.assess().usageLimit).toBeUndefined();
  });

  it.each(["Run /login if needed", "Tool said: No API key found for example."])(
    "does not classify generic diagnostics as authentication: %s",
    (text) => {
      expect(fixture().adapter.isAuthenticationError(text)).toBe(false);
    },
  );

  it("ignores authentication words in successful text, tool errors and custom messages", () => {
    const f = fixture();
    f.emit(STATE);
    const errorMessage = "No API key found for example.";
    f.emit({
      type: "tool_execution_end",
      toolName: "bash",
      isError: true,
      result: { content: errorMessage },
    });
    f.emit({ type: "message_end", message: { role: "toolResult", errorMessage } });
    f.message("stop", errorMessage);
    f.settle();
    expect(f.assess()).toMatchObject({ succeeded: true, authEvidence: false });
  });

  it("counts only the latest main assistant usage, including cached input once", () => {
    const f = fixture();
    f.emit(STATE);
    f.message("toolUse", "working", {
      usage: { input: 9000, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
    f.emit({ type: "message_update", usage: { ...USAGE, input: 900_000 } });
    f.emit({ type: "message_end", message: { role: "toolResult", usage: { input: 900_000 } } });
    f.message("stop", "answer", {
      usage: { ...USAGE, totalTokens: 10000, reasoning: 10, cacheWrite1h: 20 },
    });
    f.settle();
    expect(f.assess()).toMatchObject({
      contextTokens: 460,
      contextCompacted: false,
      contextTokensError: undefined,
    });
  });

  it.each([undefined, { ...USAGE, output: -1 }])(
    "does not retain stale occupancy when latest usage is unavailable: %j",
    (usage) => {
      const f = fixture();
      f.emit(STATE);
      f.message();
      f.message("stop", "answer", { usage });
      f.settle();
      expect(f.assess()).toMatchObject({ succeeded: true, contextTokens: undefined });
      expect(f.assess().contextTokensError).toBeDefined();
    },
  );

  it("records only successful explicit compaction without using summary usage", () => {
    const f = fixture();
    f.emit(STATE);
    f.message();
    for (const event of [
      { type: "compaction_end", aborted: true },
      { type: "compaction_end", aborted: false, errorMessage: "failed" },
    ]) {
      f.emit(event);
      expect(f.assess().contextCompacted).toBe(false);
    }
    f.emit({
      type: "compaction_end",
      aborted: false,
      result: { summary: "summary", usage: { input: 900_000 } },
    });
    f.settle();
    expect(f.assess()).toMatchObject({ contextTokens: 460, contextCompacted: true });
  });
});
