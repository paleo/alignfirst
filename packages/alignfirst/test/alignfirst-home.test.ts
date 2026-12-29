import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveAlignfirstHome } from "../src/alignfirst-home.js";
import { CliError } from "../src/cli-error.js";
import { makeTempDir, runMain } from "./helpers.js";

const SOURCE_DIRECTORY = fileURLToPath(new URL("../src/", import.meta.url));
// Skips `.alignfirst-instructions`, `.alignfirst.json`, a property access and `~/.alignfirst`.
const PATH_SEGMENT = /(?<!~\/)(?<=["'\x60/])\.alignfirst(?=["'\x60/])/;

let base: string;
let home: string;

beforeEach(() => {
  base = makeTempDir("alignfirst-variable-");
  home = join(base, "home");
  mkdirSync(home);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("resolveAlignfirstHome", () => {
  it.each([
    { value: "unset", variable: () => undefined },
    { value: "empty", variable: () => "" },
    { value: "the default home", variable: () => join(home, ".alignfirst") },
    {
      value: "the default home through a link, before it exists",
      variable: () => join(linkToHome(), ".alignfirst"),
    },
  ])("gives the default home when the variable is $value", ({ variable }) => {
    expect(resolveAlignfirstHome({ ALIGNFIRST_HOME: variable() }, home)).toEqual({
      path: join(home, ".alignfirst"),
      fromVariable: false,
    });
  });

  it.each([
    { value: "a directory that does not exist yet", create: false },
    { value: "an existing directory", create: true },
  ])("gives the directory of the variable for $value", ({ create }) => {
    const other = join(base, "other");
    if (create) mkdirSync(other);
    expect(resolveAlignfirstHome({ ALIGNFIRST_HOME: other }, home)).toEqual({
      path: other,
      fromVariable: true,
    });
  });

  it.each(["other", "./other", "~/other"])("refuses the relative value %s", (value) => {
    expect(() => resolveAlignfirstHome({ ALIGNFIRST_HOME: value }, home)).toThrow(CliError);
  });
});

describe("ALIGNFIRST_HOME", () => {
  it("fails every command on a relative value, --version included", async () => {
    const env = { ALIGNFIRST_HOME: "other" };
    const result = await runMain(["--version"], { cwd: base, home, env });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("ALIGNFIRST_HOME");
  });

  it("holds the assistant store, and leaves the default home absent", async () => {
    const other = join(base, "other");
    const result = await runMain(
      ["feedback", "add", "--project", base, "--about", "project", "--title", "T", "-m", "M"],
      { cwd: base, home, env: { ALIGNFIRST_HOME: other } },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(join(other, "assistant.store.sqlite"))).toBe(true);
    expect(existsSync(join(home, ".alignfirst"))).toBe(false);
  });

  // A path built from the home ignores the variable.
  it("has one source file that writes the path segment of the default home", () => {
    const files = readdirSync(SOURCE_DIRECTORY, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => PATH_SEGMENT.test(readFileSync(join(SOURCE_DIRECTORY, file), "utf8")));
    expect(files).toEqual(["alignfirst-home.ts"]);
  });
});

function linkToHome(): string {
  const link = join(base, "link");
  symlinkSync(home, link);
  return link;
}
