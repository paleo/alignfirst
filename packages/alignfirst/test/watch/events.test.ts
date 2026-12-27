import { describe, expect, it } from "vitest";

import {
  compareReading,
  type DiscussionReading,
  type EventDraft,
  failureEvents,
  type IssueReading,
  type PullRequestReading,
  type Reading,
} from "../../src/watch/events.js";

const ISSUE: IssueReading = {
  kind: "issue",
  state: "open",
  title: "Title",
  description: "Body",
  labels: ["bug"],
  assignees: ["ann"],
  comments: [{ id: "c1", at: "2026-01-01T10:00:00Z", author: "ann" }],
};

const PR: PullRequestReading = {
  kind: "pullRequest",
  state: "open",
  head: "aaa",
  conflict: false,
  checks: { passed: 1, failed: 0, pending: 1 },
  reviews: [],
  comments: [],
};

const SETTLED = { passed: 2, failed: 0, pending: 0 };
// Another comment at the time of the comment of ISSUE.
const SAME_SECOND = { id: "c9", at: "2026-01-01T10:00:00Z" };

const DISCUSSION: DiscussionReading = {
  kind: "discussion",
  unread: [],
  read: [],
  checkCommand: "alignfirst message check",
};

// The events of the last reading, each reading compared with the snapshot of the previous ones.
function eventsOf(...readings: Reading[]): EventDraft[] {
  let snapshot = compareReading(undefined, readings[0]).snapshot;
  let events: EventDraft[] = [];
  for (const reading of readings.slice(1)) {
    ({ snapshot, events } = compareReading(snapshot, reading));
  }
  return events;
}

describe("event rules", () => {
  it.each<[string, Reading[], EventDraft[]]>([
    ["an unchanged issue", [ISSUE, ISSUE], []],
    [
      "an issue status change",
      [ISSUE, { ...ISSUE, state: "closed (completed)" }],
      [{ type: "state", summary: expect.stringContaining("closed (completed)") }],
    ],
    [
      "an edited title and description, each named",
      [ISSUE, { ...ISSUE, title: "New", description: "New body" }],
      [
        { type: "edited", summary: expect.stringContaining("title") },
        { type: "edited", summary: expect.stringContaining("description") },
      ],
    ],
    [
      "label and assignee changes",
      [ISSUE, { ...ISSUE, labels: ["feature"], assignees: ["ann", "bob"] }],
      [
        { type: "labels", summary: expect.stringMatching(/feature.*bug/) },
        { type: "assignees", summary: expect.stringContaining("bob") },
      ],
    ],
    [
      "one event per new comment, with its author",
      [
        ISSUE,
        {
          ...ISSUE,
          comments: [
            ...ISSUE.comments,
            { id: "c2", at: "2026-01-02T10:00:00Z", author: "bob" },
            { id: "c3", at: "2026-01-03T10:00:00Z", author: "cid" },
          ],
        },
      ],
      [
        { type: "comment", summary: expect.stringContaining("bob") },
        { type: "comment", summary: expect.stringContaining("cid") },
      ],
    ],
    [
      "a reply, with its thread",
      [
        ISSUE,
        {
          ...ISSUE,
          comments: [
            ...ISSUE.comments,
            { id: "c2", at: "2026-01-02T10:00:00Z", author: "bob", thread: "c1" },
          ],
        },
      ],
      [{ type: "reply", summary: expect.stringMatching(/bob.*c1/) }],
    ],
    [
      "a new comment in the same second as the newest one seen, listed first",
      [ISSUE, { ...ISSUE, comments: [{ ...SAME_SECOND, author: "bob" }, ...ISSUE.comments] }],
      [{ type: "comment", summary: expect.stringContaining("bob") }],
    ],
    [
      "a comment replacing another in the same second",
      [ISSUE, { ...ISSUE, comments: [{ ...SAME_SECOND, author: "bob" }] }],
      [{ type: "comment", summary: expect.stringContaining("bob") }],
    ],
    ["a merged PR", [PR, { ...PR, state: "merged" }], [{ type: "state", summary: "merged" }]],
    [
      "a draft marked ready",
      [{ ...PR, state: "draft" }, PR],
      [{ type: "state", summary: "ready for review" }],
    ],
    [
      "settled checks",
      [PR, { ...PR, checks: SETTLED }],
      [{ type: "checks", summary: expect.stringContaining("2 passed") }],
    ],
    [
      "a first failure while checks run",
      [PR, { ...PR, checks: { passed: 1, failed: 1, pending: 1 } }],
      [{ type: "checks", summary: expect.stringContaining("1 failed") }],
    ],
    [
      "checks still settled",
      [
        { ...PR, checks: SETTLED },
        { ...PR, checks: SETTLED },
      ],
      [],
    ],
    [
      "a new head, whose checks count from zero",
      [
        { ...PR, checks: SETTLED },
        { ...PR, head: "bbb", checks: SETTLED },
      ],
      [
        { type: "commits", summary: expect.stringContaining("bbb") },
        { type: "checks", summary: expect.stringContaining("2 passed") },
      ],
    ],
    [
      "a conflict across an unknown mergeability",
      [PR, { ...PR, conflict: undefined }, { ...PR, conflict: true }],
      [{ type: "mergeability", summary: expect.any(String) }],
    ],
    ["an unknown mergeability", [PR, { ...PR, conflict: undefined }], []],
    [
      "a first known mergeability",
      [
        { ...PR, conflict: undefined },
        { ...PR, conflict: true },
      ],
      [],
    ],
    [
      "a new verdict of a reviewer",
      [
        { ...PR, reviews: [{ author: "ann", verdict: "commented", at: "2026-01-01T10:00:00Z" }] },
        { ...PR, reviews: [{ author: "ann", verdict: "approved", at: "2026-01-02T10:00:00Z" }] },
      ],
      [{ type: "review", summary: expect.stringMatching(/ann.*approved/) }],
    ],
    [
      "entries entering and leaving a list",
      [
        { kind: "list", entries: [{ id: "#1", title: "One" }] },
        { kind: "list", entries: [{ id: "#2", title: "Two" }] },
      ],
      [
        { type: "entered", summary: expect.stringContaining("#2") },
        { type: "left", summary: expect.stringContaining("#1") },
      ],
    ],
    [
      "a changed command output",
      [
        { kind: "output", text: "a\nb\n" },
        { kind: "output", text: "a\nc\n" },
      ],
      [{ type: "changed", summary: expect.stringMatching(/\+ c.*- b/) }],
    ],
  ])("reports %s", (_name, readings, expected) => {
    expect(eventsOf(...readings)).toEqual(expected);
  });

  it("bounds the excerpt of a changed output to 10 lines and 1,000 characters", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `${index}`.padEnd(150, "x"));
    const [event] = eventsOf(
      { kind: "output", text: "" },
      { kind: "output", text: lines.join("\n") },
    );
    expect(event.summary.length).toBeLessThanOrEqual(1_001);
    expect(event.summary).not.toContain(lines[10]);
  });

  it.each([
    [4, []],
    [5, ["failing"]],
    [6, []],
  ])("reports failing once, at 5 consecutive failures: %i", (failures, types) => {
    expect(failureEvents(failures, "gh exited").map((event) => event.type)).toEqual(types);
  });
});

describe("readings of the assistant store", () => {
  it("ends a message watch with the event of its reading", () => {
    const end = { type: "read", summary: "message 1 was read" };
    const baseline = compareReading(undefined, { kind: "message" });
    expect(baseline).toMatchObject({ events: [] });
    expect(baseline.ended).toBeFalsy();
    const comparison = compareReading(baseline.snapshot, { kind: "message", end });
    expect(comparison).toMatchObject({ events: [end], ended: true });
  });

  it("reports a message of a discussion once, one unread at the baseline included", () => {
    const first = { ...DISCUSSION, unread: [4] };
    const both = { ...DISCUSSION, unread: [4, 7] };
    expect(eventsOf(first, first)).toEqual([messageEvent(4)]);
    expect(eventsOf(first, first, both)).toEqual([messageEvent(7)]);
    expect(eventsOf(first, first, both, both)).toEqual([]);
    // Read between two polls, the messages leave the reading.
    expect(eventsOf(first, both, DISCUSSION, { ...DISCUSSION, unread: [9] })).toEqual([
      messageEvent(9),
    ]);
  });

  it("reports the reads that follow the baseline, once", () => {
    const before = { ...DISCUSSION, read: [3] };
    const after = { ...DISCUSSION, read: [3, 5, 6] };
    expect(eventsOf(before, before)).toEqual([]);
    expect(eventsOf(before, after)).toEqual([
      { type: "read", summary: expect.stringContaining("5") },
      { type: "read", summary: expect.stringContaining("6") },
    ]);
    expect(eventsOf(before, after, after)).toEqual([]);
  });

  it("ends a discussion watch with the closure, after the last messages", () => {
    const { snapshot } = compareReading(undefined, DISCUSSION);
    const closed = { ...DISCUSSION, unread: [4], closed: "closed by the other side" };
    expect(compareReading(snapshot, closed)).toMatchObject({
      events: [messageEvent(4), { type: "closed", summary: "closed by the other side" }],
      ended: true,
    });
    expect(compareReading(undefined, closed).ended).toBe(true);
  });
});

function messageEvent(id: number): EventDraft {
  return { type: "message", summary: expect.stringContaining(`message ${id} `) };
}
