import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/config-error.js";
import { judgeCostUsd } from "../src/cost.js";
import { readJudgePrices } from "../src/judge-settings.js";

describe("judgeCostUsd", () => {
  it.each<{ input: string | undefined; output: string | undefined; expected: number | undefined }>([
    { input: "0.5", output: "2", expected: 1.5 },
    { input: undefined, output: "2", expected: undefined },
    { input: "0.5", output: undefined, expected: undefined },
  ])("prices with input $input and output $output USD/MTok", ({ input, output, expected }) => {
    const prices = readJudgePrices((name) =>
      name === "OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK" ? input : output,
    );
    const usage = {
      model: "openrouter/vendor/beta",
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    };
    expect(judgeCostUsd(usage, prices)).toBe(expected);
  });
});

describe("readJudgePrices", () => {
  it.each(["0,10", "-1"])("rejects the malformed price %s", (raw) => {
    expect(() => readJudgePrices(() => raw)).toThrow(ConfigError);
  });
});
