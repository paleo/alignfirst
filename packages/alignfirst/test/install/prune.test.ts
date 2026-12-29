import { expect, it } from "vitest";

import { releasesToPrune } from "../../src/install/prune.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

it("keeps the default, the previous default, the machine pin and the releases used within 30 days", () => {
  const pruned = releasesToPrune({
    releases: ["1.0.0", "0.9.0", "0.8.0", "0.7.0", "0.6.0", "0.5.0"],
    defaultVersion: "1.0.0",
    previousDefault: "0.9.0",
    machinePin: "0.8.0",
    lastUsed: new Map([
      ["1.0.0", NOW - 90 * DAY],
      ["0.9.0", NOW - 90 * DAY],
      ["0.8.0", NOW - 90 * DAY],
      ["0.7.0", NOW - 29 * DAY],
      ["0.6.0", NOW - 31 * DAY],
    ]),
    now: NOW,
  });
  expect(pruned.sort()).toEqual(["0.5.0", "0.6.0"]);
});
