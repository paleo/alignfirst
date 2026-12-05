import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { makeCompanionProject, makeSink, makeTempDir, packageVersion, runMain } from "./helpers.js";

const NPX_ENV = { npm_config_user_agent: "npm/11", npm_command: "exec" };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("alignfirst CLI", () => {
  it("reports the installed package version", async () => {
    expect((await runMain(["--version"], { cwd: temp() })).stdout.trim()).toBe(packageVersion);
  });

  it("rejects retired settings for project commands while help/version remain usable", async () => {
    const cwd = temp();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cli: ">=1.0.0" }),
    );
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("/cli");
    expect((await runMain(["--help"], { cwd })).code).toBe(0);
    expect((await runMain(["--version"], { cwd })).code).toBe(0);
    expect((await runMain(["config"], { cwd })).code).toBe(1);
  });

  it("does not load the retired filename", async () => {
    const cwd = temp();
    writeFileSync(join(cwd, ".alignfirst.json"), "{");
    expect((await runMain(["conventions"], { cwd })).code).toBe(0);
  });

  it("fails project commands on an invalid registry", async () => {
    const { root, home, project } = makeCompanionProject({ docs: "yes" });
    dirs.push(root);
    const result = await runMain(["conventions"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(join(home, ".alignfirst", "companions", "registry.json"));
  });
});

describe("pinned version check", () => {
  it("blocks a command under error while --version, doctor and setup still run", async () => {
    const home = temp();
    installPinnedSkill(home, "0.0.1");
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(
      join(home, ".alignfirst", "settings.json"),
      JSON.stringify({ versionMismatch: "error" }),
    );
    const blocked = await runMain(["conventions"], { cwd: home, home, env: NPX_ENV });
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("alignfirst@0.0.1");
    for (const args of [["--version"], ["doctor"], ["setup"]])
      expect((await runMain(args, { cwd: home, home, env: NPX_ENV })).code, args[0]).toBe(0);
  });

  it("starts one background skills update under the default setting", async () => {
    const home = temp();
    installPinnedSkill(home, "0.0.1");
    const updates: string[][] = [];
    const code = await main({
      argv: ["node", "alignfirst", "conventions"],
      cwd: home,
      env: NPX_ENV,
      home,
      stdout: makeSink(),
      stderr: makeSink(),
      startSkillsUpdate: (command, args) => updates.push([...command.args, ...args]),
    });
    expect(code).toBe(0);
    expect(updates).toHaveLength(1);
  });
});

function installPinnedSkill(home: string, cliVersion: string): void {
  const dir = join(home, ".agents", "skills", "alspec");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nmetadata:\n  version: "5.0.0"\n  cli-version: "${cliVersion}"\n---\n`,
  );
}

function temp(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}
