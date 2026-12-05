import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import {
  nestedCompanionDirs,
  sharedCompanionDirs,
  strayRegistryKeys,
} from "../src/project-layout.js";
import {
  makeCompanionProject,
  makeSink,
  makeTempDir,
  packageVersion,
  runMain,
  writeRegistry,
} from "./helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("doctor command", () => {
  it("renders the external Skills update through the launching runner", async () => {
    const home = temp();
    installSkill(join(home, ".agents", "skills"), "alignfirst", "3.0.0");
    const stdout = makeSink();
    const env = { npm_config_user_agent: "bun/1", npm_command: "exec", PATH: "" };
    expect(
      await main({
        argv: ["runtime", "alignfirst", "doctor"],
        cwd: home,
        home,
        env,
        evidence: { runtime: "bun", env, cwd: home, executable: "/runtime" },
        stdout,
        stderr: makeSink(),
      }),
    ).toBe(0);
    expect(stdout.text()).toContain("bunx --bun skills update --global --yes");
  });

  it("reports a profile without a companion and warns about unmatched profile keys", async () => {
    const { root, home, project } = makeCompanionProject({});
    dirs.push(root);
    writeRegistry(home, {
      projects: {
        "~/app": { aligndev: { profile: "unprovisioned" } },
        "~/gone": { aligndev: { profile: "work" } },
      },
    });
    const result = await runMain(["doctor"], { cwd: project, home });
    expect(result.stdout).toContain("unprovisioned");
    expect(result.stdout).toContain("~/gone");
  });

  it("reports selected companion and project paths", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      docs: "companion",
      ".plans": "project",
    });
    dirs.push(root);
    mkdirSync(join(project, ".plans"));
    const result = await runMain(["doctor"], { cwd: project, env: { PATH: "" }, home });
    expect(result.code).toBe(0);
    for (const path of [
      join(companion, "alignfirst.json"),
      join(companion, ".alignfirst-instructions"),
      join(companion, "docs"),
      join(project, ".data"),
      join(project, ".plans"),
    ])
      expect(result.stdout).toContain(path);
  });

  it.each([
    { clone: "a legacy clone", entry: ".local-wt/workspace-registry" },
    { clone: "a leftover .local-wt", entry: ".local-wt/logs" },
  ])("warns about $clone with the upgrade command", async ({ entry }) => {
    const cwd = temp();
    mkdirSync(join(cwd, entry), { recursive: true });
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(lineOf(result.stdout, "upgrade-data-dir")).toMatch(/^\[warn\] Workspace: /);
  });

  it("accepts a missing assistant guide in a companion placement", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      assistantInstructionsFile: "companion",
      docs: "companion",
    });
    dirs.push(root);
    const result = await runMain(["doctor"], { cwd: project, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, join(companion, "ASSISTANTS.md"))).toBe("ok");
    expect(levelOf(result.stdout, join(companion, "docs"))).toBe("warn");
  });

  it("continues after an invalid project config", async () => {
    const cwd = temp();
    writeFileSync(join(cwd, "alignfirst.json"), "{");
    installSkill(join(cwd, ".agents", "skills"), "alignfirst", "4.2.3");
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(join(cwd, "alignfirst.json"));
    expect(result.stdout).toContain("4.2.3");
  });

  it("reports the configured default branch and installed skill version", async () => {
    const cwd = temp();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        conventions: { git: { defaultBranch: "release/integration" } },
      }),
    );
    installSkill(join(cwd, ".agents", "skills"), "alignfirst", "3.12.0");
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.stdout).toContain("release/integration");
    expect(result.stdout).toContain("3.12.0");
  });

  it("reports the aligndev skill at info level without expecting it", async () => {
    const home = temp();
    const root = join(home, ".agents", "skills");
    installSkill(root, "alspec", "4.0.0");
    const absent = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(absent.stdout, "aligndev")).toBe("info");

    installSkill(root, "aligndev", "1.0.1", "0.0.1");
    const present = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(present.stdout, "aligndev 1.0.1")).toBe("info");
    expect(present.stdout).toContain(root);
  });

  it("warns about a pin that differs from the running version", async () => {
    const home = temp();
    const root = join(home, ".agents", "skills");
    installSkill(root, "alspec", "5.0.0", packageVersion);
    installSkill(root, "alplan", "5.0.0", "0.0.1");
    installSkill(root, "al", "5.0.0");
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "alspec 5.0.0")).toBe("ok");
    expect(lineOf(result.stdout, "alspec 5.0.0")).toContain(packageVersion);
    expect(levelOf(result.stdout, "alplan 5.0.0")).toBe("warn");
    expect(lineOf(result.stdout, "alplan 5.0.0")).toContain("0.0.1");
    expect(levelOf(result.stdout, " al 5.0.0")).toBe("ok");
  });

  it("warns about a skill that predates v5", async () => {
    const home = temp();
    installSkill(join(home, ".agents", "skills"), "alspec", "4.9.0", packageVersion);
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "alspec 4.9.0")).toBe("warn");
  });
});

describe("registry warnings", () => {
  it("lists the keys that name no git main worktree", () => {
    const { root, home, project } = makeCompanionProject({});
    dirs.push(root);
    mkdirSync(join(project, "src"));
    writeRegistry(home, {
      projects: {
        "~": { dir: "home" },
        "~/app": { dir: "app" },
        "~/app/src": { dir: "app_src" },
        "~/gone": { dir: "gone" },
      },
    });
    expect(strayRegistryKeys(home).sort()).toEqual(["~", "~/app/src", "~/gone"]);
  });

  it("groups the keys sharing a companion directory, whatever its spelling", () => {
    const home = temp();
    writeRegistry(home, {
      projects: {
        "~/app": { dir: "app" },
        "~/one": { dir: "shared" },
        "~/two": { dir: "~/.alignfirst/companions/shared" },
      },
    });
    expect(sharedCompanionDirs(home)).toEqual([
      { dir: join(companionsDir(home), "shared"), keys: ["~/one", "~/two"] },
    ]);
  });

  it("finds a companion directory inside another key's companion directory", () => {
    const home = temp();
    writeRegistry(home, {
      projects: { "~/app": { dir: "app" }, "~/one": { dir: "team" }, "~/two": { dir: "team/two" } },
    });
    const team = join(companionsDir(home), "team");
    expect(nestedCompanionDirs(home)).toEqual([
      { dir: join(team, "two"), keys: ["~/two"], outerDir: team, outerKeys: ["~/one"] },
    ]);
  });
});

/** The level of the first doctor line mentioning `fragment`. */
function levelOf(stdout: string, fragment: string): string | undefined {
  const line = lineOf(stdout, fragment);
  return line === undefined ? undefined : /^\[(\w+)\]/u.exec(line)?.[1];
}

function lineOf(stdout: string, fragment: string): string | undefined {
  return stdout.split("\n").find((candidate) => candidate.includes(fragment));
}

function companionsDir(home: string): string {
  return join(realpathSync(home), ".alignfirst", "companions");
}

function installSkill(root: string, name: string, version: string, cliVersion?: string): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const pin = cliVersion === undefined ? "" : `  cli-version: "${cliVersion}"\n`;
  writeFileSync(join(dir, "SKILL.md"), `---\nmetadata:\n  version: "${version}"\n${pin}---\n`);
}

function temp(): string {
  const dir = makeTempDir("alignfirst-doctor-");
  dirs.push(dir);
  return dir;
}
