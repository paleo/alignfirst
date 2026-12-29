import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  configureGit,
  git,
  initRepository,
  makeCompanionProject,
  makeTempDir,
  runMain,
} from "./helpers.js";

const dirs: string[] = [];
const ASSISTANT = { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" };
const ASK =
  "ask the user for the ticket ID. With access to the tracker, offer to create the ticket there.";
const devServer = {
  ports: { first: 28100, last: 28199, declare: ["app"] },
  servers: [
    {
      kind: "spawn",
      name: "app",
      exec: { run: ["false"] },
      ready: { log: "ready" },
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("context command", () => {
  it("reads project context without including assistant-only instructions", async () => {
    const cwd = temp();
    mkdirSync(join(cwd, "docs"));
    mkdirSync(join(cwd, ".alignfirst-instructions"));
    writeFileSync(
      join(cwd, ".alignfirst-instructions", "context.md"),
      "\nRun the tests with `npm test`.\n\n",
    );
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, devServer, assistantInstructionsFile: "assistant.md" }),
    );
    writeFileSync(join(cwd, "assistant.md"), "Assistant-only instructions\n");
    const result = await runMain(["context"], { cwd });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Run the tests with `npm test`.");
    expect(result.stdout).not.toContain("Assistant-only instructions");
  });

  it("reads the instructions and the docmap from the companion", async () => {
    const { root, home, project, companion } = makeCompanionProject({});
    dirs.push(root);
    mkdirSync(join(companion, "docs"), { recursive: true });
    writeFileSync(join(companion, "docs", "topic.md"), "---\ntitle: Topic\n---\n\n# Topic\n");
    mkdirSync(join(companion, ".alignfirst-instructions"));
    writeFileSync(
      join(companion, ".alignfirst-instructions", "context.md"),
      "Companion instructions.\n",
    );
    writeFileSync(
      join(companion, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, workspace: {} }),
    );
    writeFileSync(
      join(project, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, devServer }),
    );
    const result = await runMain(["context"], { cwd: project, home });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Companion instructions.");
    expect(result.stdout).toContain(`alignfirst docmap --root ${join(companion, "docs")}`);
    expect(result.stdout).toContain("topic.md");
  });
});

describe("assistant context command", () => {
  it("prints a default ASSISTANTS.md, also through the hidden aliases", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cwd = temp();
    const path = join(cwd, "ASSISTANTS.md");
    writeFileSync(path, "Use the project workflow.\n");
    const canonical = await runMain(["assistant", "context"], { cwd });
    expect(canonical).toMatchObject({ code: 0, stderr: "" });
    expect(canonical.stdout).toContain(path);
    expect(canonical.stdout).toContain("Use the project workflow.");
    expect(await runMain(["assistant-instructions"], { cwd })).toEqual(canonical);
    expect(warn).not.toHaveBeenCalled();
    const legacy = await runMain(["developer-instructions"], { cwd });
    expect(legacy).toEqual(canonical);
    expect(warn).toHaveBeenCalled();
  });

  it("preserves custom content and reports its absolute source", async () => {
    const cwd = temp();
    const path = join(cwd, "handbook", "workflow.md");
    mkdirSync(join(cwd, "handbook"));
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        assistantInstructionsFile: "handbook/workflow.md",
        devServer,
      }),
    );
    const content = "\n# Workflow\r\n\nSee [setup](./setup.md). {{LITERAL}} $HOME\n  ";
    writeFileSync(path, content);
    const result = await runMain(["assistant", "context"], { cwd });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(path);
    expect(result.stdout).toContain(content.trimEnd());
  });

  it.each([
    { name: "a blank default file", file: undefined, content: " \n\t\n" },
    { name: "a missing configured file", file: "guide.md", content: undefined },
  ])("prints the guidance alone for $name", async ({ file, content }) => {
    const cwd = temp();
    if (file !== undefined) {
      writeFileSync(
        join(cwd, "alignfirst.json"),
        JSON.stringify({ schemaVersion: 1, assistantInstructionsFile: file }),
      );
    }
    if (content !== undefined) writeFileSync(join(cwd, file ?? "ASSISTANTS.md"), content);
    const result = await runMain(["assistant", "context"], { cwd });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).not.toContain("<assistant-instructions");
  });

  // Step 1 of the `change` guide reads the instruction on the line that starts with this label.
  it.each([
    { name: "without an assistant section", assistant: undefined, instruction: ASK },
    { name: "under `ask`", assistant: { newTicket: "ask" }, instruction: ASK },
    {
      name: "under `tracker`",
      assistant: { newTicket: "tracker" },
      instruction:
        "create the ticket in the tracker. Without access to the tracker, ask the user for the ticket ID.",
    },
    {
      name: "under `side`",
      assistant: { newTicket: "side" },
      instruction: "reserve a side ticket.",
    },
  ])(
    "prints the instruction for work without a ticket, $name",
    async ({ assistant, instruction }) => {
      const section = await assistantSettings(assistant);
      expect(section.trim()).toBe(`Work without a ticket: ${instruction}`);
    },
  );

  // The dispatcher guide finds each value on the line that starts with its label.
  it.each([
    {
      name: "every text setting",
      dispatcher: {
        questionChannel: "Comment on the ticket.",
        ticketProject: "The Linear project names the repository.",
        readyTicket: "In Backlog.",
        questionTicket: "Assigned to Alice.",
        feedbackIssue: "In acme/feedback.",
      },
      lines: [
        "QUESTION_CHANNEL: Comment on the ticket.",
        "TICKET_PROJECT: The Linear project names the repository.",
        "READY_TICKET: In Backlog.",
        "QUESTION_TICKET: Assigned to Alice.",
        "FEEDBACK_ISSUE: In acme/feedback.",
      ],
    },
    {
      name: "no setting",
      dispatcher: {},
      lines: [
        "QUESTION_CHANNEL: none.",
        "TICKET_PROJECT: none.",
        "READY_TICKET: none.",
        "QUESTION_TICKET: none.",
        "FEEDBACK_ISSUE: none.",
      ],
    },
    {
      name: "a line break in a value",
      dispatcher: {
        readyTicket: "In Backlog,\r\n  or in Todo.",
        review: { when: ["Billing\nor tax."] },
      },
      lines: ["READY_TICKET: In Backlog, or in Todo.", "- Billing or tax."],
    },
  ])("prints the dispatcher settings with $name", async ({ dispatcher, lines }) => {
    const section = await dispatcherSettings(dispatcher);
    expect(section.split("\n")).toEqual(expect.arrayContaining(lines));
  });

  // The dispatcher guide finds both lists by their headings.
  it("lists the review criteria and the instructions of the start place", async () => {
    const criteria = "Review criteria:";
    const instructions = "Instructions for the dispatcher:";
    const section = await dispatcherSettings({
      review: { when: ["Billing.", "Taxes."] },
      instructions: ["Answer in French."],
    });
    const [beforeInstructions, instructionItems] = section.split(`${instructions}\n`);
    expect(beforeInstructions.split(`${criteria}\n`)[1].trim()).toBe("- Billing.\n- Taxes.");
    expect(instructionItems.trim().split("\n").at(-1)).toBe("- Answer in French.");
    expect(await dispatcherSettings({ review: { when: [] } })).not.toContain(criteria);
    expect(await dispatcherSettings({})).not.toContain(criteria);
  });

  it("gives the dispatcher its limit, if any", async () => {
    const unlimited = await dispatcherSettings({});
    const limited = await dispatcherSettings({ maxParallelAssistants: 4 });
    expect(unlimited).not.toMatch(/\d/);
    expect(limited).toMatch(/\b4\b/);
  });

  it("gives a review instruction of its own to each kind of `review.when`", async () => {
    const instructionsOf = async (dispatcher: object) =>
      (await dispatcherSettings(dispatcher)).split("Instructions for the dispatcher:\n")[1];
    const always = await instructionsOf({ review: { when: "always" } });
    const none = await instructionsOf({ review: { when: [] } });
    const onCriteria = await instructionsOf({ review: { when: ["Billing."] } });
    expect(await instructionsOf({})).toBe(always);
    expect(always).toContain("Every finished");
    expect(none).toContain("No finished");
    expect(onCriteria).toContain("review criterion");
  });

  it("gives the dispatcher the approvals of a review, if any", async () => {
    expect(await dispatcherSettings({ review: {} })).not.toMatch(/\d/);
    expect(await dispatcherSettings({ review: { approvals: 3 } })).toContain("3 approvals");
  });

  // A guest dispatcher marks its comments with this signature, which the setup guide documents.
  it.each([
    { name: "by default", dispatcher: {}, signs: true },
    { name: "with `ownAccount: false`", dispatcher: { ownAccount: false }, signs: true },
    { name: "with `ownAccount: true`", dispatcher: { ownAccount: true }, signs: false },
  ])("gives the dispatcher its signature $name: $signs", async ({ dispatcher, signs }) => {
    const section = await dispatcherSettings(dispatcher);
    expect(section.includes("`— Dispatcher`")).toBe(signs);
  });

  it("prints no dispatcher setting without a dispatcher section", async () => {
    const section = await dispatcherSettings(undefined);
    expect(section).toContain("Dispatcher: not configured.");
    expect(section).not.toContain("QUESTION_CHANNEL");
  });

  it.each([
    {
      reader: "a dispatcher session",
      env: { ...ASSISTANT, ALIGNFIRST_DISPATCHER: "1" },
      read: true,
    },
    { reader: "another non-interactive assistant", env: ASSISTANT, read: false },
    { reader: "an interactive session", env: { CLAUDECODE: "1" }, read: false },
    {
      reader: "a session under several harnesses",
      env: { CLAUDECODE: "1", CODEX_THREAD_ID: "thread" },
      read: false,
    },
  ])("gives $reader the dispatcher settings: $read", async ({ env, read }) => {
    const { stdout } = await runMain(["assistant", "context"], {
      cwd: configured({ dispatcher: { questionChannel: "Ask Alice." } }),
      env,
    });
    expect(stdout.includes("# Dispatcher Settings")).toBe(read);
    expect(stdout.includes("QUESTION_CHANNEL: Ask Alice.")).toBe(read);
  });

  it("prints no dispatcher section to an assistant of a project without one", async () => {
    const { stdout } = await runMain(["assistant", "context"], {
      cwd: configured({}),
      env: ASSISTANT,
    });
    expect(stdout).not.toContain("ispatcher");
  });

  it("prints the tracker to every assistant, only when configured", async () => {
    const tracker = {
      platform: "linear",
      cli: "linear-acme",
      scope: "The team ACME.",
      statuses: { todo: "Backlog", spec: "In Spec", inProgress: "Doing", review: "Checking" },
      assignees: { review: "alice", spec: "The creator\n  of the ticket.", inProgress: "bob" },
    };
    const env = { ALIGNFIRST_ASSISTANT_HARNESS: "claude" };
    const command = ["assistant", "context"];
    const full = await runMain(command, { cwd: configured({ tracker }), env });
    const section = full.stdout.split("# Tracker\n")[1];
    for (const value of ["linear-acme", "The team ACME."]) expect(section).toContain(value);
    // The guides cite the statuses in board order, and the assignee lines by their labels.
    expect(section).toContain(
      [
        "Statuses: To do is `Backlog`, Spec is `In Spec`, In progress is `Doing`, review is `Checking`.",
        "Spec assignee: The creator of the ticket.",
        "In progress assignee: bob",
        "Review assignee: alice",
      ].join("\n"),
    );
    const partial = await runMain(command, {
      cwd: configured({ tracker: { platform: "gitlab" } }),
      env,
    });
    expect(partial.stdout.split("# Tracker\n")[1]).toContain("gitlab");
    expect(partial.stdout).not.toContain("undefined");
    expect(partial.stdout).not.toContain("assignee");
    const absent = await runMain(command, { cwd: configured({}), env });
    expect(absent.stdout).not.toContain("# Tracker");
  });

  it("keeps the assistant and dispatcher settings out of `context`", async () => {
    const cwd = temp();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, assistant: { newTicket: "side" }, dispatcher: {} }),
    );
    const { stdout } = await runMain(["context"], { cwd });
    expect(stdout).not.toContain("# Assistant Settings");
    expect(stdout).not.toContain("# Dispatcher Settings");
  });

  it("fails before output for an unreadable guide", async () => {
    const cwd = temp();
    const path = join(cwd, "ASSISTANTS.md");
    mkdirSync(path);
    const result = await runMain(["assistant", "context"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(path);
  });

  it.each([
    { name: "default", link: "ASSISTANTS.md", target: "shared.md", file: "ASSISTANTS.md" },
    { name: "missing nested", link: "guides", target: ".", file: "guides/new/guide.md" },
  ])("refuses only there a $name guide linked out of its root", async ({ link, target, file }) => {
    const cwd = temp();
    const outside = temp();
    writeFileSync(join(outside, "shared.md"), "Shared guide\n");
    symlinkSync(join(outside, target), join(cwd, link));
    const config = file === "ASSISTANTS.md" ? undefined : { assistantInstructionsFile: file };
    if (config !== undefined)
      writeFileSync(join(cwd, "alignfirst.json"), JSON.stringify({ schemaVersion: 1, ...config }));
    const refused = await runMain(["assistant", "context"], { cwd });
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain(join(cwd, file));
    expect((await runMain(["context"], { cwd })).code).toBe(0);
    expect((await runMain(["config", "--json"], { cwd })).code).toBe(0);
  });

  it("refuses a companion guide linked out of the companion into the project", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      assistantInstructionsFile: "companion",
    });
    dirs.push(root);
    mkdirSync(companion, { recursive: true });
    writeFileSync(join(project, "shared.md"), "Project file\n");
    symlinkSync(join(project, "shared.md"), join(companion, "ASSISTANTS.md"));
    const result = await runMain(["assistant", "context"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(join(companion, "ASSISTANTS.md"));
  });

  it("refuses a guide whose symbolic link loops", async () => {
    const cwd = temp();
    const path = join(cwd, "ASSISTANTS.md");
    symlinkSync(path, path);
    const result = await runMain(["assistant", "context"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(path);
  });

  it("treats a guide behind a broken folder link as missing", async () => {
    const cwd = temp();
    symlinkSync(join(temp(), "missing"), join(cwd, "guides"));
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, assistantInstructionsFile: "guides/guide.md" }),
    );
    const result = await runMain(["assistant", "context"], { cwd });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).not.toContain("<assistant-instructions");
  });

  it("uses linked-branch instructions and configuration from nested cwd, not main", async () => {
    const root = temp();
    configureGit(root);
    const main = join(root, "main");
    initRepository(main);
    writeFileSync(
      join(main, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        assistantInstructionsFile: "main.md",
      }),
    );
    writeFileSync(join(main, "main.md"), "Main instructions\n");
    git(main, "add", ".");
    git(main, "commit", "--quiet", "-m", "instructions");
    const linked = join(root, "linked");
    git(main, "worktree", "add", "--quiet", "-b", "task", linked);
    writeFileSync(
      join(linked, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        assistantInstructionsFile: "branch.md",
        devServer,
      }),
    );
    writeFileSync(join(linked, "branch.md"), "Branch instructions\n");
    const nested = join(linked, "src", "nested");
    mkdirSync(nested, { recursive: true });
    const result = await runMain(["assistant", "context"], { cwd: nested });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(join(linked, "branch.md"));
    expect(result.stdout).toContain("Branch instructions");
    expect(result.stdout).not.toContain("Main instructions");
    expect(result.stdout).toContain("alignfirst dev status");
    expect((await runMain(["assistant", "context"], { cwd: main })).stdout).toContain(
      "Main instructions",
    );
  });

  it("uses the logical companion override independently of the selected configuration", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      alignfirst: "project",
      assistantInstructionsFile: "companion",
    });
    dirs.push(root);
    mkdirSync(companion, { recursive: true });
    writeFileSync(
      join(project, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        assistantInstructionsFile: "workflow.md",
        devServer,
      }),
    );
    writeFileSync(
      join(companion, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, workspace: {} }),
    );
    writeFileSync(join(project, "workflow.md"), "Wrong project guide\n");
    writeFileSync(join(companion, "workflow.md"), "Selected companion guide\n");
    const result = await runMain(["assistant", "context"], { cwd: project, home });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(join(companion, "workflow.md"));
    expect(result.stdout).toContain("Selected companion guide");
    expect(result.stdout).not.toContain("Wrong project guide");
    expect(result.stdout).toContain("alignfirst dev status");
  });
});

/** The `# Assistant Settings` section that `assistant context` prints. */
async function assistantSettings(assistant: object | undefined): Promise<string> {
  const result = await runMain(["assistant", "context"], { cwd: configured({ assistant }) });
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout.split("# Assistant Settings\n\n")[1].split("# Dispatcher Settings")[0];
}

/** The `# Dispatcher Settings` section that `assistant context` prints. */
async function dispatcherSettings(dispatcher: object | undefined): Promise<string> {
  const result = await runMain(["assistant", "context"], { cwd: configured({ dispatcher }) });
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout.split("# Dispatcher Settings\n\n")[1];
}

/** A project with these sections in its `alignfirst.json`. */
function configured(sections: object): string {
  const cwd = temp();
  writeFileSync(join(cwd, "alignfirst.json"), JSON.stringify({ schemaVersion: 1, ...sections }));
  return cwd;
}

function temp(): string {
  const dir = makeTempDir("alignfirst-context-");
  dirs.push(dir);
  return dir;
}
