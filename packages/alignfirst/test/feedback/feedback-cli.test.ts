import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { storePath } from "../../src/store/database.js";
import { makeTempDir, runMain } from "../helpers.js";

let home: string;

beforeEach(() => {
  home = makeTempDir("alignfirst-feedback-");
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function run(...args: string[]) {
  return runMain(["feedback", ...args], { cwd: home, home });
}

async function succeed(...args: string[]): Promise<string> {
  const result = await run(...args);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout;
}

async function add(title: string): Promise<void> {
  await succeed("add", "--about", "alignfirst", "--title", title, "--message", "Details.");
}

async function list(): Promise<object[]> {
  return JSON.parse(await succeed("list", "--json"));
}

function useDatabase<T>(action: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(storePath(home));
  try {
    return action(database);
  } finally {
    database.close();
  }
}

function ageReports(days: number): void {
  useDatabase((database) =>
    database
      .prepare("UPDATE feedback_report SET created_at = datetime('now', ?)")
      .run(`-${days} days`),
  );
}

describe("feedback", () => {
  it("counts a report on a dismissed entry, which stays dismissed", async () => {
    await add("Odd");
    await succeed("dismiss", "1", "--reason", "By design");
    await succeed("add", "--same-as", "1", "--ticket", "AB-1");
    expect(await list()).toMatchObject([
      { id: 1, title: "Odd", state: "dismissed", resolution: "By design", reports: 2 },
    ]);
  });

  it("prunes the resolved entries without a report for 90 days, never a pending one", async () => {
    await add("Escalated");
    await add("Pending");
    await add("Reported again");
    await succeed("mark-escalated", "1", "3", "--issue", "https://example.com/1");
    ageReports(91);
    await succeed("add", "--same-as", "3");
    expect(await list()).toMatchObject([
      { title: "Pending", reports: 1 },
      { title: "Reported again", reports: 2 },
    ]);
    const orphans = useDatabase((database) =>
      database.prepare("SELECT id FROM feedback_report WHERE feedback_id = 1").all(),
    );
    expect(orphans).toEqual([]);
  });

  it("changes no entry when one ID is unknown", async () => {
    await add("Known");
    const result = await run("mark-escalated", "1", "7", "--issue", "https://example.com/1");
    expect(result.code).toBe(1);
    expect(await list()).toMatchObject([{ id: 1, state: "pending" }]);
  });

  it.each([
    ["both forms", ["--same-as", "1", "--title", "Odd"]],
    ["an unknown --about", ["--about", "team", "--title", "Odd", "-m", "Details."]],
    ["a blank title", ["--about", "other", "--title", " ", "-m", "Details."]],
    ["no message", ["--about", "other", "--title", "Odd"]],
  ])("refuses to add with %s", async (_label, args) => {
    await add("Known");
    expect((await run("add", ...args)).code).toBe(1);
    expect(await list()).toMatchObject([{ title: "Known", reports: 1 }]);
  });
});
