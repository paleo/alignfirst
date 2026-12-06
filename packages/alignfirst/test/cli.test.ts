import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { makeCompanionProject, makeTempDir, packageVersion, runMain } from "./helpers.js";

const OTHER_VERSION = "0.0.1-pinned";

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

describe("alignfirst CLI version pin", () => {
  it.each(["constructor", "toString", "hasOwnProperty"])(
    "reports %s setup as an unknown command",
    async (command) => {
      const result = await runMain([command, "setup"], { cwd: temp() });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(command);
    },
  );

  it("fails project commands under another version than the project pin", async () => {
    const cwd = temp();
    const file = writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(packageVersion);
    expect(result.stderr).toContain(OTHER_VERSION);
    expect(result.stderr).toContain(file);
    for (const args of [["--version"], ["config"], ["doctor"]])
      expect((await runMain(args, { cwd })).code).toBe(0);
  });

  it("reports the mismatch before validating the rest of the project configuration", async () => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION, futureField: true });
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(OTHER_VERSION);
  });

  it("lets the project pin take precedence over the global pin", async () => {
    const cwd = temp();
    const home = temp();
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(
      join(home, ".alignfirst", "settings.json"),
      JSON.stringify({ cliVersion: OTHER_VERSION }),
    );
    expect((await runMain(["conventions"], { cwd, home })).code).toBe(1);
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: packageVersion });
    expect((await runMain(["conventions"], { cwd, home })).code).toBe(0);
  });

  it("ignores a broken global settings file under a matching project pin", async () => {
    const cwd = temp();
    const home = temp();
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(join(home, ".alignfirst", "settings.json"), "{");
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: packageVersion });
    expect((await runMain(["conventions"], { cwd, home })).code).toBe(0);
  });

  // Workspace setup and cross-worktree stops launch them with the caller's CLI.
  it.each([
    [["workspace", "setup"]],
    [["workspace", "--json", "wait"]],
    [["workspace", "__finalize"]],
    [["dev", "setup"]],
    [["dev", "down"]],
  ])("runs %j under another version than the pin", async (args) => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    // The temporary directory is no Git repository, so the command fails after the check.
    const result = await runMain(args, { cwd });
    expect(result.stderr).not.toContain(OTHER_VERSION);
  });
});

function writeProjectConfig(dir: string, config: object): string {
  const file = join(dir, "alignfirst.json");
  writeFileSync(file, JSON.stringify(config));
  return file;
}

function temp(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}
