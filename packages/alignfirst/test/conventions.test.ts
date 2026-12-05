import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { configureGit, git, makeCompanionProject, makeTempDir, runMain } from "./helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("conventions command", () => {
  it("renders configured conventions, local work files, and ignored searches", async () => {
    const cwd = makeProject();
    mkdirSync(join(cwd, ".plans"));
    mkdirSync(join(cwd, ".local"));
    mkdirSync(join(cwd, ".data"));
    mkdirSync(join(cwd, ".local-wt"));
    writeFileSync(join(cwd, ".gitignore"), ".plans\n.local\n.data\n.local-wt\n");
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        conventions: {
          ticketIdPattern: "^\\d+$",
          git: {
            defaultBranch: "main",
            branchNameTemplate: "{TICKET_ID}/{slug-1-3-words}",
            commit: { style: "conventionalCommit", ticketReference: "bracketedHash" },
            agentCoauthoring: false,
          },
        },
        plans: { autoArchive: true },
      }),
    );
    const result = await runMain(["conventions"], { cwd });
    for (const value of [
      "^\\d+$",
      "{TICKET_ID}/{slug-1-3-words}",
      "type: [#TICKET_ID] summary",
      "`.plans`",
      "`.local`",
      "`.data`",
      "`.local-wt`",
    ])
      expect(result.stdout).toContain(value);
    const lines = result.stdout.split("\n");
    const commitsIndex = lines.findIndex((line) => line.startsWith("Commits:"));
    expect(lines[commitsIndex]).not.toContain("attribution");
    expect(lines[commitsIndex + 1]).toMatch(/^Agent attribution:/);
  });

  it("renders the agent attribution rule without a commit configuration", async () => {
    const cwd = makeProject();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, conventions: { git: { agentCoauthoring: false } } }),
    );
    const { stdout } = await runMain(["conventions"], { cwd });
    expect(stdout).toMatch(/^Agent attribution:/m);
    expect(stdout).not.toMatch(/^Commits:/m);
  });

  it("gives the absolute path of a companion .plans and leaves it out of the searches", async () => {
    const { root, home, project, companion } = makeCompanionProject({ ".plans": "companion" });
    dirs.push(root);
    mkdirSync(join(companion, ".plans"), { recursive: true });
    mkdirSync(join(project, ".plans"));
    mkdirSync(join(project, ".local"));
    writeFileSync(join(project, ".gitignore"), ".plans\n.local\n");
    const result = await runMain(["conventions"], { cwd: project, home });
    expect(result.stdout).toContain(join(companion, ".plans"));
    expect(result.stdout).toContain(".local");
    expect(result.stdout).not.toContain("`.plans`");
  });

  it("lists the kernel-owned .data paths when the project shares .data", async () => {
    const cwd = makeProject();
    mkdirSync(join(cwd, ".data/logs"), { recursive: true });
    mkdirSync(join(cwd, ".data/workspace-registry"));
    writeFileSync(join(cwd, ".gitignore"), ".data/logs/\n.data/workspace-registry\n");
    const { stdout } = await runMain(["conventions"], { cwd });
    expect(stdout).toContain("`.data/logs` and `.data/workspace-registry`");
    expect(stdout).not.toContain("`.data`");
  });

  it("does not list an ignored directory that contains tracked files", async () => {
    const cwd = makeProject();
    mkdirSync(join(cwd, ".local"));
    writeFileSync(join(cwd, ".local", "file"), "tracked\n");
    git(cwd, "add", "-f", ".local/file");
    git(cwd, "commit", "--quiet", "-m", "track local");
    writeFileSync(join(cwd, ".gitignore"), ".local\n");
    expect((await runMain(["conventions"], { cwd })).stdout).not.toContain(".local");
  });
});

function makeProject(): string {
  const cwd = makeTempDir("alignfirst-conventions-");
  dirs.push(cwd);
  configureGit(cwd);
  git(cwd, "init", "--quiet");
  writeFileSync(join(cwd, "README.md"), "project\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "--quiet", "-m", "init");
  return cwd;
}
