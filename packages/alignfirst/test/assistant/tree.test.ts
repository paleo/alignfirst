import { describe, expect, it } from "vitest";

import type { ActivityRecord } from "../../src/activity.js";
import { buildAssistantTrees, type TreeInput } from "../../src/assistant/tree.js";

const NOW = new Date("2026-12-11T12:00:00.000Z");

function record(overrides: Partial<ActivityRecord>): ActivityRecord {
  return {
    kind: "agent",
    owner: null,
    assistantId: null,
    agentId: null,
    cwd: "/project",
    ticket: null,
    sessionFile: null,
    pid: 1,
    pidStartTime: null,
    startedAt: "2026-12-11T11:00:00.000Z",
    ...overrides,
  };
}

function assistant(id: string, owner: string | null, pid = 1): ActivityRecord {
  return record({ kind: "assistant", assistantId: id, owner, pid });
}

function build(overrides: Partial<TreeInput>) {
  return buildAssistantTrees({
    caller: "claude:caller",
    all: false,
    activity: [],
    watchCount: () => 0,
    processTable: undefined,
    now: NOW,
    ...overrides,
  });
}

describe("buildAssistantTrees", () => {
  it("nests each assistant under its owner, below the caller", () => {
    const [root] = build({
      activity: [
        assistant("a1", "claude:caller"),
        assistant("a2", "assistant:a1"),
        record({ owner: "assistant:a2", ticket: "7" }),
        record({ owner: "claude:caller" }),
        assistant("b1", "pi:other"),
      ],
    });
    expect(root).toMatchObject({
      owner: "claude:caller",
      agents: [{}],
      assistants: [
        {
          assistantId: "a1",
          runningSeconds: 3600,
          agents: [],
          assistants: [{ assistantId: "a2", agents: [{ ticket: "7" }], assistants: [] }],
        },
      ],
    });
    expect(root.assistants).toHaveLength(1);
  });

  it("builds one tree per top-level owner with --all, a terminal owner as null", () => {
    const trees = build({
      all: true,
      activity: [
        assistant("a1", "claude:caller"),
        record({ owner: "assistant:a1" }),
        assistant("t1", null),
        record({ kind: "watch", owner: "pi:other" }),
      ],
    });
    expect(trees.map(({ owner }) => owner)).toEqual(["claude:caller", "pi:other", null]);
    expect(trees[2].assistants.map(({ assistantId }) => assistantId)).toEqual(["t1"]);
  });

  it("counts the stored watches of each node and marks a live watch as waiting", () => {
    const [root] = build({
      activity: [
        assistant("a1", "claude:caller"),
        record({ kind: "watch", owner: "assistant:a1" }),
      ],
      watchCount: (owner) => (owner === "assistant:a1" ? 3 : 1),
    });
    expect(root).toMatchObject({ watches: 1, waiting: false });
    expect(root.assistants[0]).toMatchObject({ watches: 3, waiting: true });
  });

  it("sums the resident memory of an assistant's process and its descendants", () => {
    const processTable = [
      "    1     0   100",
      "  100     1  1000",
      "  200   100   500",
      "  300   200   250",
      "  400     1  9999",
      "",
    ].join("\n");
    const activity = [assistant("a1", "claude:caller", 100)];
    expect(build({ activity, processTable })[0].assistants[0].memoryBytes).toBe(1750 * 1024);
    expect(build({ activity })[0].assistants[0].memoryBytes).toBeNull();
  });
});
