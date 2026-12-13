import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createHarnessLoop, type HarnessLoop } from "../src/harness-loop.js";

const start = { type: "agent_start" };
const settle = { type: "agent_settled", aborted: false };

function status(running: number, ended: number) {
  return statusText(JSON.stringify({ running, ended }));
}

function statusText(statusText: string | undefined) {
  return { type: "extension_ui_request", method: "setStatus", statusKey: "jobs", statusText };
}

// Feeds the records and returns the decisions taken.
function feed(loop: HarnessLoop, ...records: Record<string, unknown>[]) {
  return records.flatMap((record) => loop.feed(record) ?? []);
}

describe("harness loop", () => {
  it("cancels a dialog request", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
    expect(loop.feed({ type: "extension_ui_request", id: "d1", method: "select" })).toEqual({
      type: "reply",
      record: { type: "extension_ui_response", id: "d1", cancelled: true },
    });
  });

  it("finishes at the first settlement without any status record", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
    expect(feed(loop, start, settle)).toEqual([{ type: "finish", capped: false }]);
  });

  it("waits while a job runs, then wakes once it ended", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
    expect(feed(loop, start, status(1, 0), settle)).toEqual([]);
    expect(feed(loop, status(0, 1))).toEqual([{ type: "wake", last: false }]);
  });

  it("wakes for an ended job while another runs, when the harness asks for it", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "finish", wakeWhileRunning: true });
    expect(feed(loop, start, status(2, 0), settle)).toEqual([]);
    expect(feed(loop, status(1, 1))).toEqual([{ type: "wake", last: false }]);
    expect(feed(loop, start, status(1, 0), settle)).toEqual([]);
  });

  it("waits for every job by default, even with an ended one", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
    expect(feed(loop, start, status(2, 0), settle, status(1, 1))).toEqual([]);
    expect(feed(loop, status(0, 2))).toEqual([{ type: "wake", last: false }]);
  });

  it("decides on the settlement of the wake run, not on the recovery before it opens", () => {
    const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
    expect(feed(loop, start, status(0, 1), settle)).toEqual([{ type: "wake", last: false }]);
    expect(feed(loop, status(0, 0), start)).toEqual([]);
    expect(feed(loop, settle)).toEqual([{ type: "finish", capped: false }]);
  });

  it("marks the final wake turn as last", () => {
    const loop = createHarnessLoop({ wakeTurns: 2, atCap: "pause" });
    expect(feed(loop, start, status(0, 1), settle, start, settle)).toEqual([
      { type: "wake", last: false },
      { type: "wake", last: true },
    ]);
  });

  describe("pausing at the cap", () => {
    function paused() {
      const loop = createHarnessLoop({ wakeTurns: 1, atCap: "pause" });
      expect(feed(loop, start, status(0, 1), settle, start, settle)).toEqual([
        { type: "wake", last: true },
        { type: "pause" },
      ]);
      return loop;
    }

    it("decides again when a steered run settles", () => {
      expect(feed(paused(), start, settle)).toEqual([{ type: "pause" }]);
      expect(feed(paused(), status(0, 0), start, settle)).toEqual([
        { type: "finish", capped: false },
      ]);
    });

    it("wakes on a grant while notices are held", () => {
      expect(paused().grant(3)).toEqual({ type: "wake", last: false });
    });

    it("finishes on a grant once nothing is held", () => {
      const loop = paused();
      feed(loop, status(0, 0));
      expect(loop.grant(3)).toEqual({ type: "finish", capped: false });
    });
  });

  it.each([
    { running: 1, ended: 0, capped: true },
    { running: 0, ended: 1, capped: true },
    { running: 0, ended: 0, capped: false },
  ])(
    "finishes when the last wake run settles with $running running and $ended ended",
    ({ running, ended, capped }) => {
      const loop = createHarnessLoop({ wakeTurns: 1, atCap: "finish" });
      expect(feed(loop, start, status(0, 1), settle)).toEqual([{ type: "wake", last: true }]);
      expect(feed(loop, start, status(running, ended), settle)).toEqual([
        { type: "finish", capped },
      ]);
    },
  );

  it.each([undefined, "2 jobs running", '{"running":"1","ended":0}'])(
    "counts the status text %j as zero",
    (text) => {
      const loop = createHarnessLoop({ wakeTurns: 10, atCap: "pause" });
      expect(feed(loop, start, status(1, 1), statusText(text), settle)).toEqual([
        { type: "finish", capped: false },
      ]);
    },
  );

  it("is byte-identical to its copy in alignfirst", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../alignfirst/src/code/harness-loop.ts")).toBe(read("../src/harness-loop.ts"));
  });
});
