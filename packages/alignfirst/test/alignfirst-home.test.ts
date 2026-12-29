import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveAlignfirstHome } from "../src/alignfirst-home.js";
import { CliError } from "../src/cli-error.js";
import { makeTempDir, runMain } from "./helpers.js";

const TEMPLATE_DIRECTORY = fileURLToPath(new URL("../templates/", import.meta.url));
const SOURCE_DIRECTORY = fileURLToPath(new URL("../src/", import.meta.url));
// Skips `.alignfirst-instructions`, `.alignfirst.json`, a property access and `~/.alignfirst`.
const PATH_SEGMENT = /(?<!~\/)(?<=["'\x60/])\.alignfirst(?=["'\x60/])/;

// The install store and its lock keep the literal: they ignore the variable.
const DEFAULT_HOME_LITERAL = /~\/\.alignfirst(?!\/install\b)/;
// They describe the default itself.
const DEFAULT_HOME_SENTENCES = ["By default, it is `~/.alignfirst`."];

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
    const files = readTexts(SOURCE_DIRECTORY)
      .filter(({ text }) => PATH_SEGMENT.test(text))
      .map(({ file }) => file);
    expect(files).toEqual(["alignfirst-home.ts"]);
  });

  // Under the variable, the literal sends the reader to the wrong directory.
  it("has one source file, and no template, that names the default home literally", () => {
    const files = [...readTexts(SOURCE_DIRECTORY), ...readTexts(TEMPLATE_DIRECTORY)]
      .filter(({ text }) => DEFAULT_HOME_LITERAL.test(withoutAllowedSentences(text)))
      .map(({ file }) => file);
    expect(files).toEqual(["alignfirst-home.ts"]);
  });
});

function readTexts(directory: string): { file: string; text: string }[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => ({ file: relative(directory, path), text: readFileSync(path, "utf8") }));
}

function withoutAllowedSentences(text: string): string {
  return DEFAULT_HOME_SENTENCES.reduce((rest, sentence) => rest.replaceAll(sentence, ""), text);
}

function linkToHome(): string {
  const link = join(base, "link");
  symlinkSync(home, link);
  return link;
}
