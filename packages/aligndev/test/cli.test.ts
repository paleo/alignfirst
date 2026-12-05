import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { makeSink } from "./helpers.js";

const PACKAGE_JSON = new URL("../package.json", import.meta.url);

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function run(
  args: string[],
  home = makeHome(),
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = makeSink();
  const stderr = makeSink();
  const code = await main({
    argv: ["node", "aligndev", ...args],
    cwd: home,
    env: { ...env, HOME: home },
    home,
    stdout,
    stderr,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "aligndev-cli-"));
  homes.push(home);
  return home;
}

describe("aligndev", () => {
  it("prints the package version", async () => {
    const { version } = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as { version: string };
    for (const flag of ["--version", "-v"]) {
      const result = await run([flag]);
      expect(result).toEqual({ code: 0, stdout: `${version}\n`, stderr: "" });
    }
  });

  it.each([[], ["nope"]])("rejects missing or unknown commands %j", async (...args) => {
    const result = await run(args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
  });

  it("blocks guide under a pinned version mismatch and keeps --version usable", async () => {
    const home = makeHome();
    const skill = join(home, ".agents", "skills", "aligndev");
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      '---\nmetadata:\n  version: "5.0.0"\n  cli-version: "0.0.1"\n---\n',
    );
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(
      join(home, ".alignfirst", "settings.json"),
      JSON.stringify({ versionMismatch: "error" }),
    );
    const env = { npm_config_user_agent: "npm/11", npm_command: "exec" };
    const guide = await run(["guide"], home, env);
    expect(guide.code).toBe(1);
    expect(guide.stderr).toContain("aligndev@0.0.1");
    expect((await run(["--version"], home, env)).code).toBe(0);
  });
});
