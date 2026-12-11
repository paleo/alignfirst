import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { listActivity, openActivity } from "../src/activity.js";
import { makeTempDir } from "./helpers.js";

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
      pid: DEAD_PID,
      pidStartTime: null,
      cwd: home,
      ticket: null,
      sessionFile: null,
      startedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const activity = openActivity(home, {
    kind: "watch",
    owner: "live",
    assistantId: null,
    cwd: home,
    ticket: null,
    sessionFile: null,
  });

  expect(listActivity(home).map((record) => [record.owner, record.pid])).toEqual([
    ["live", process.pid],
  ]);
  expect(existsSync(stale)).toBe(false);

  activity.close();
  expect(readdirSync(directory)).toEqual([]);
});
