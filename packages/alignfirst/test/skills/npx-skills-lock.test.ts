import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import type { CommandContext } from "../../src/context.js";
import { readNpxSkillsLock, releaseLockEntries } from "../../src/skills/npx-skills-lock.js";
import { makeSink, makeTempDir } from "../helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("releaseLockEntries", () => {
  it("keeps an entry that another tool replaced after the takeover selected it", () => {
    const home = makeTempDir("alignfirst-skills-lock-");
    dirs.push(home);
    const path = join(home, ".agents", ".skill-lock.json");
    mkdirSync(join(home, ".agents"));
    writeLock(path, { alspec: "paleo/alignfirst", alplan: "paleo/alignfirst" });
    const ctx = makeContext(home);
    const selected = readNpxSkillsLock(ctx);
    writeLock(path, { alspec: "another/repo", alplan: "paleo/alignfirst" });

    expect(releaseLockEntries(ctx, selected, ["alspec", "alplan"]).removed).toEqual(["alplan"]);
    expect(JSON.parse(readFileSync(path, "utf8")).skills).toEqual({
      alspec: { source: "another/repo" },
    });
  });
});

function writeLock(path: string, sources: Record<string, string>): void {
  const skills = Object.fromEntries(
    Object.entries(sources).map(([name, source]) => [name, { source }]),
  );
  writeFileSync(path, JSON.stringify({ version: 3, skills }));
}

function makeContext(home: string): CommandContext {
  return {
    home,
    cwd: home,
    env: {},
    form: "alignfirst",
    runnerForm: "npx -y alignfirst",
    version: "0.0.0",
    stdin: Readable.from([]),
    stdout: makeSink(),
    stderr: makeSink(),
  };
}
