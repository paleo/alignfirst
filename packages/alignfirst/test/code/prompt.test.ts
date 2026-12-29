import { describe, expect, it } from "vitest";

import { buildPrompt } from "../../src/code/prompt.js";

const RESUMED = {
  role: "agent",
  form: "alignfirst",
  newSession: false,
  awareness: false,
  harness: "claude",
} as const;

describe("buildPrompt", () => {
  it("preserves the raw message when no protocol or context is supplied", () => {
    const message = "Fix `a`\n$(do not execute)\n  preserve this indentation";
    expect(buildPrompt({ ...RESUMED, message })).toBe(message);
  });

  it("preserves supplied project context, history and instruction in that order", () => {
    const contextContent = "Conventions\n  Literal project input";
    const catchupContent = "- .plans/29/A1-spec.md (40000 bytes)";
    const message = "What remains?\n  Keep the supplied question.";
    const prompt = buildPrompt({
      ...RESUMED,
      contextContent,
      catchupContent,
      message,
    });
    expect(prompt).toContain(contextContent);
    expect(prompt).toContain(catchupContent);
    expect(prompt).toContain(message);
    expect(prompt.indexOf(contextContent)).toBeLessThan(prompt.indexOf(catchupContent));
    expect(prompt.indexOf(catchupContent)).toBeLessThan(prompt.indexOf(message));
  });

  it.each(["claude", "pi", "agy", "grok"] as const)(
    "opens a new %s session without a run context",
    (harness) => {
      const message = "Go.";
      expect(buildPrompt({ ...RESUMED, newSession: true, harness, message })).toBe(message);
    },
  );

  // Antigravity's sandbox hides the CLI: a guide command run before the rule fails.
  it("states the sandbox rule of a new agy assistant before its guide command", () => {
    const prompt = buildPrompt({
      ...RESUMED,
      role: "assistant",
      newSession: true,
      harness: "agy",
      message: "Go.",
    });
    const rule = prompt.indexOf("BypassSandbox: true");
    expect(rule).toBeGreaterThan(-1);
    expect(rule).toBeLessThan(prompt.indexOf("alignfirst assistant guide"));
    expect(prompt).toMatch(/Go\.$/);
  });

  it("gives a new Grok assistant the same prompt as a new Claude assistant", () => {
    const input = { ...RESUMED, role: "assistant", newSession: true, message: "Go." } as const;
    expect(buildPrompt({ ...input, harness: "grok" })).toBe(buildPrompt(input));
  });

  // The message that starts a run outranks the playbook: a sentence added to the run context
  // would override the guides.
  it.each([
    {
      run: "assistant",
      dispatcher: false,
      runContext: [
        "You are an AlignFirst Assistant, started by `alignfirst assistant new`.",
        "You run non-interactively: nobody reads the conversation while you work, and your " +
          "final message is your report to whoever started you.",
        "Run `alignfirst assistant guide` and follow it.",
      ],
    },
    {
      run: "dispatcher",
      dispatcher: true,
      runContext: [
        "You are an AlignFirst Assistant, started as a dispatcher by `alignfirst dispatcher run`.",
        "You work in turns, and nobody reads the conversation while you work. Each message " +
          "brings new events: handle them, then end your turn. The next events open your next turn.",
        "Run `alignfirst assistant guide` and follow it.",
      ],
    },
  ])(
    "opens a new $run with its introduction and the guide command alone",
    ({ dispatcher, runContext }) => {
      const prompt = buildPrompt({
        ...RESUMED,
        role: "assistant",
        newSession: true,
        dispatcher,
        message: "Go.",
      });
      expect(prompt).toBe(
        ["## Run context", runContext.join("\n"), "## Current instruction", "Go."].join("\n\n"),
      );
    },
  );

  it("resumes an assistant session with the message alone", () => {
    const message = "Here is the answer.";
    expect(buildPrompt({ ...RESUMED, role: "assistant", harness: "agy", message })).toBe(message);
  });

  // Such a session does not read its guide again: it would wait for comments that nobody sends.
  it("opens the resume of a dispatched session outside its supervisor with a run context", () => {
    const prompt = buildPrompt({
      ...RESUMED,
      role: "assistant",
      resumedOutsideSupervisor: true,
      message: "Here is the answer.",
    });
    expect(prompt).toMatch(
      /^## Run context\n\n\S.*\n\n## Current instruction\n\nHere is the answer\.$/s,
    );
  });

  it("tells a new Codex session to wait for its jobs before ending its turn", () => {
    const prompt = buildPrompt({ ...RESUMED, newSession: true, harness: "codex", message: "Go." });
    expect(prompt).toMatch(/## Run context\n\n.*wait for each one you started/);
  });

  // An agent reads no guide: without the command in its prompt, it never reads its messages.
  it.each([
    { run: "new", newSession: true },
    { run: "resumed", newSession: false },
  ])("tells a $run agent run to check its messages when awareness is on", ({ newSession }) => {
    const prompt = buildPrompt({ ...RESUMED, newSession, awareness: true, message: "Go." });
    expect(prompt).toContain("`alignfirst message check`");
    expect(prompt).toMatch(/Go\.$/);
  });

  // The guide of an assistant names `assistant awareness`, and a dispatcher is refused the check.
  it.each([
    { run: "new", newSession: true },
    { run: "resumed", newSession: false },
  ])("leaves the check of the messages out of a $run assistant run", ({ newSession }) => {
    const prompt = buildPrompt({
      ...RESUMED,
      role: "assistant",
      newSession,
      awareness: true,
      message: "Go.",
    });
    expect(prompt).not.toContain("message check");
  });
});
