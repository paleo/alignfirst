import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDispatcher } from "../../src/dispatcher/dispatcher-store.js";
import { openStoreDatabase, storePath } from "../../src/store/database.js";
import { alignfirstHomeOf, makeTempDir, runMain } from "../helpers.js";
import { makeRepository, useProjectFixtures } from "../project/fixtures.js";

// A path outside any repository: the report has no project.
const NO_PROJECT = ["--project", "."];

let home: string;

useProjectFixtures();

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
  await succeed("add", ...NO_PROJECT, "--about", "alignfirst", "--title", title, "-m", "Details.");
}

async function list(): Promise<object[]> {
  return JSON.parse(await succeed("list", "--json"));
}

function useDatabase<T>(action: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(storePath(alignfirstHomeOf(home)));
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
    await succeed("add", ...NO_PROJECT, "--same-as", "1", "--ticket", "AB-1");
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
    await succeed("add", ...NO_PROJECT, "--same-as", "3");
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
    ["both forms", [...NO_PROJECT, "--same-as", "1", "--title", "Odd"]],
    ["an unknown --about", [...NO_PROJECT, "--about", "team", "--title", "Odd", "-m", "Details."]],
    ["a blank title", [...NO_PROJECT, "--about", "other", "--title", " ", "-m", "Details."]],
    ["no message", [...NO_PROJECT, "--about", "other", "--title", "Odd"]],
    ["no project", ["--about", "other", "--title", "Odd", "-m", "Details."]],
    ["no project for a known entry", ["--same-as", "1"]],
    ["a project that does not exist", ["--project", "missing", "--same-as", "1"]],
  ])("refuses to add with %s", async (_label, args) => {
    await add("Known");
    expect((await run("add", ...args)).code).toBe(1);
    expect(await list()).toMatchObject([{ title: "Known", reports: 1 }]);
  });
});

describe("feedback in a dispatcher session", () => {
  let start: string;
  let other: string;
  let dispatcher: NodeJS.ProcessEnv;

  beforeEach(async () => {
    start = makeRepository(home, "start");
    other = makeRepository(home, "other");
    const database = await openStoreDatabase(alignfirstHomeOf(home));
    try {
      const { id } = ensureDispatcher(database, start);
      dispatcher = { ALIGNFIRST_ASSISTANT_ID: id, ALIGNFIRST_DISPATCHER: "1" };
    } finally {
      database.close();
    }
    await record(start, "Own");
    await record(other, "Foreign");
    await record(other, "Joined");
    await record(start, "Shared");
    await record(home, "Outside a repository");
    await runFrom(start, ["add", "--project", start, "--same-as", "3"]);
    await runFrom(start, ["add", "--project", other, "--same-as", "4", "--ticket", "OT-9"]);
  });

  function runFrom(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
    return runMain(["feedback", ...args], { cwd, home, env });
  }

  // Every report is recorded from the start place, as by the assistants that a dispatcher starts.
  async function record(project: string, title: string): Promise<void> {
    const entry = ["--about", "project", "--title", title, "-m", `Body of ${title}.`];
    const result = await runFrom(start, ["add", "--project", project, ...entry]);
    expect(result.code, result.stderr).toBe(0);
  }

  async function titles(cwd: string, env?: NodeJS.ProcessEnv): Promise<string[]> {
    const { stdout } = await runFrom(cwd, ["list", "--pending", "--json"], env);
    return JSON.parse(stdout).map(({ title }: { title: string }) => title);
  }

  it("lists only the entries first reported for its start place, wherever it calls from", async () => {
    expect(await titles(other, dispatcher)).toEqual(["Own", "Shared"]);
    expect(await titles(start)).toHaveLength(5);
  });

  it("shows no entry first reported for another project", async () => {
    for (const id of ["2", "3"]) {
      const result = await runFrom(start, ["show", id], dispatcher);
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).not.toContain("Body of");
    }
  });

  it("shows its entry without the project and ticket of a report from elsewhere", async () => {
    const { stdout } = await runFrom(start, ["show", "4"], dispatcher);
    expect(stdout).toContain("Body of Shared.");
    expect(stdout).toContain(start);
    expect(stdout).not.toContain(other);
    expect(stdout).not.toContain("OT-9");
    expect((await runFrom(start, ["show", "4"])).stdout).toContain("OT-9");
  });
});
