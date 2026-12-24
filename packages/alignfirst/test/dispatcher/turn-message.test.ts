import { expect, it } from "vitest";

import { readOutcome } from "../../src/dispatcher/turn-message.js";

it.each<[string, string | undefined, string | undefined]>([
  ["the outcome of a report", "Outcome: done\n\nThe PR is open.", "done"],
  ["the first word of the line", "Outcome: waiting for an answer", "waiting"],
  [
    "the last line, after the reports of earlier turns",
    "Outcome: done\n\nOutcome: failed",
    "failed",
  ],
  ["none without a line of its own", "The Outcome: done line is missing.", undefined],
  ["none for an unknown word", "Outcome: partial", undefined],
  ["none without a result", undefined, undefined],
])("reads %s", (_name, result, outcome) => {
  expect(readOutcome(result)).toBe(outcome);
});
