import type { JudgeUsage } from "./judge.js";
import type { JudgePrices } from "./judge-settings.js";

/** USD cost of one judge call; `undefined` (unknown) without prices. */
export function judgeCostUsd(
  usage: JudgeUsage,
  prices: JudgePrices | undefined,
): number | undefined {
  if (!prices) return;
  return (
    (usage.inputTokens * prices.inputPerMtok + usage.outputTokens * prices.outputPerMtok) /
    1_000_000
  );
}

/** Sums costs; one unknown cost makes the sum unknown. */
export function sumCosts(costs: (number | undefined)[]): number | undefined {
  let total = 0;
  for (const cost of costs) {
    if (cost === undefined) return;
    total += cost;
  }
  return total;
}
