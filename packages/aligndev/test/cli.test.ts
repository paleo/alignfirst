import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { makeSink, writeSettings } from "./helpers.js";

const PACKAGE_JSON = new URL("../package.json", import.meta.url);
const OTHER_VERSION = "0.0.1-pinned";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function run(
  args: string[],
  settings?: object,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const home = mkdtempSync(join(tmpdir(), "aligndev-cli-"));
  homes.push(home);
  if (settings !== undefined) writeSettings(home, settings);
  const stdout = makeSink();
  const stderr = makeSink();
  const code = await main({
    argv: ["node", "aligndev", ...args],
    cwd: home,
    env: { HOME: home },
    home,
    stdout,
    stderr,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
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
});

describe("aligndev version pin", () => {
  it.each([[["guide"]], [["project"]], [["code", "--help"]]])(
    "fails %j under another version than the pin",
    async (args) => {
      const result = await run(args, { cliVersion: OTHER_VERSION });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(packageVersion());
      expect(result.stderr).toContain(OTHER_VERSION);
    },
  );

  it("keeps --version available under another version than the pin", async () => {
    expect((await run(["--version"], { cliVersion: OTHER_VERSION })).code).toBe(0);
  });

  it("keeps code status available with a malformed pin", async () => {
    expect((await run(["code", "status", "--help"], { cliVersion: "latest" })).code).toBe(0);
  });

  it("runs a command under the pinned version", async () => {
    expect((await run(["guide"], { cliVersion: packageVersion() })).code).toBe(0);
  });
});

function packageVersion(): string {
  const { version } = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as { version: string };
  return version;
}
