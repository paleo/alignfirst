import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runSkillsUpdate } from "../../src/skills/update-child.js";
import { makeSink, makeTempDir } from "../helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("runSkillsUpdate", () => {
  // `doctor` reads a last line of `update.log` that starts with `Error:` as a failed update.
  it("relays a failed child without ending the output with an Error line", () => {
    const dir = makeTempDir("alignfirst-skills-child-");
    dirs.push(dir);
    const bin = join(dir, "child.mjs");
    // The child fails unless it runs the command of the contract between releases.
    writeFileSync(
      bin,
      'if (process.argv.slice(2).join(" ") === "skills update") {\n' +
        '  process.stdout.write("child report\\n");\n' +
        '  process.stderr.write("Error: boom\\n");\n' +
        "}\n" +
        "process.exitCode = 1;\n",
    );
    const stdout = makeSink();
    const stderr = makeSink();

    runSkillsUpdate({ env: {}, stdout, stderr }, { runtime: process.execPath, bin, cwd: dir });

    expect(stdout.text()).toContain("child report");
    expect(stderr.text()).toContain("  Error: boom");
    const lines = `${stdout.text()}${stderr.text()}`.trimEnd().split("\n");
    expect(lines.at(-1)).not.toMatch(/^Error:/);
  });
});
