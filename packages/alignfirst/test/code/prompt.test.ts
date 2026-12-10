import { describe, expect, it } from "vitest";

import { buildPrompt } from "../../src/code/prompt.js";

const RESUMED = { form: "alignfirst", newSession: false, harness: "claude" } as const;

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

  it("tells a Pi agent that its jobs outlast the turn, within ten wake turns", () => {
    const prompt = buildPrompt({ ...RESUMED, newSession: true, harness: "pi", message: "Go." });
    expect(runContext(prompt)).toMatch(/at most 10 wake turns/);
  });

  it("tells a non-Pi agent to wait for its jobs before ending its turn", () => {
    const prompt = buildPrompt({ ...RESUMED, newSession: true, harness: "codex", message: "Go." });
    expect(runContext(prompt)).toMatch(/wait for each one you started/);
    expect(runContext(prompt)).not.toMatch(/wake turn/);
  });
});

function runContext(prompt: string): string {
  const match = /## Run context\n\n([\s\S]*?)\n\n## /.exec(prompt);
  if (match === null) throw new Error("The prompt has no run context.");
  return match[1];
}
