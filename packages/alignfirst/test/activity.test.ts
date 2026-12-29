import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { listActivity, openActivity } from "../src/activity.js";
import { alignfirstHomeOf, makeTempDir } from "./helpers.js";

// Above the Linux pid limit: probing it fails with ESRCH.
const DEAD_PID = 2147483647;

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("drops and deletes the record of an exited process, and keeps the current one", () => {
  const home = makeTempDir("alignfirst-activity-");
  homes.push(home);
  const directory = join(home, ".alignfirst", "activity");
  mkdirSync(directory, { recursive: true });
  const stale = join(directory, "stale.json");
  writeFileSync(
    stale,
    JSON.stringify({
      kind: "watch",
      owner: "gone",
      assistantId: null,
      agentId: null,
      pid: DEAD_PID,
      pidStartTime: null,
      cwd: home,
      ticket: null,
      sessionFile: null,
      startedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const activity = openActivity(alignfirstHomeOf(home), {
    kind: "watch",
    owner: "live",
    assistantId: null,
    agentId: null,
    cwd: home,
    ticket: null,
    sessionFile: null,
  });

  expect(listActivity(alignfirstHomeOf(home)).map((record) => [record.owner, record.pid])).toEqual([
    ["live", process.pid],
  ]);
  expect(existsSync(stale)).toBe(false);

  activity.close();
  expect(readdirSync(directory)).toEqual([]);
});

it("returns a no-op handle when the activity path cannot be created", () => {
  const home = makeTempDir("alignfirst-activity-");
  homes.push(home);
  mkdirSync(join(home, ".alignfirst"), { recursive: true });
  writeFileSync(join(home, ".alignfirst", "activity"), "not a directory\n");

  const activity = openActivity(alignfirstHomeOf(home), {
    kind: "agent",
    owner: "live",
    assistantId: null,
    agentId: null,
    cwd: home,
    ticket: null,
    sessionFile: null,
  });

  expect(() => activity.close()).not.toThrow();
});

it("ignores cleanup failures when the activity directory becomes unwritable", () => {
  const home = makeTempDir("alignfirst-activity-");
  homes.push(home);
  const directory = join(home, ".alignfirst", "activity");
  const activity = openActivity(alignfirstHomeOf(home), {
    kind: "agent",
    owner: "live",
    assistantId: null,
    agentId: null,
    cwd: home,
    ticket: null,
    sessionFile: null,
  });

  chmodSync(directory, 0o500);
  try {
    expect(() => activity.close()).not.toThrow();
  } finally {
    chmodSync(directory, 0o700);
  }
});
