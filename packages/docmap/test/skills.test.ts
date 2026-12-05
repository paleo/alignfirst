import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { findInstalledSkill, resolveSkillRoots } from "../src/skills.js";

const dirs: string[] = [];
const DEFAULT_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("resolveSkillRoots", () => {
  it.each([
    ["unset", undefined, (home: string) => join(home, ".pi", "agent")],
    ["empty", "", (home: string) => join(home, ".pi", "agent")],
    ["bare tilde", "~", (home: string) => home],
    ["tilde", "~/custom agent", (home: string) => join(home, "custom agent")],
    ["file URL", pathToFileURL("/opt/custom agent").href, () => join("/opt", "custom agent")],
    [
      "relative, without shell expansion",
      "~otheruser/$HOME",
      (_home: string, cwd: string) => join(cwd, "~otheruser", "$HOME"),
    ],
  ])("resolves the Pi root from the supplied context: %s", (_case, value, agentDir) => {
    vi.stubEnv("PI_CODING_AGENT_DIR", join(temp(), "ambient-agent"));
    vi.stubEnv("HOME", temp());
    const home = temp();
    const cwd = temp();
    const roots = resolveSkillRoots({ home, cwd, env: { PI_CODING_AGENT_DIR: value } });
    expect(roots).toEqual([
      ...DEFAULT_ROOTS.map((root) => join(home, root)),
      join(agentDir(home, cwd), "skills"),
    ]);
  });

  it("replaces only the default Pi root and preserves shared/Claude/Codex precedence", () => {
    const home = temp();
    installSkill(join(home, ".pi", "agent", "skills"), "alplan", "4.0.0");
    installSkill(join(home, ".claude", "skills"), "al", "4.0.1");
    installSkill(join(home, ".codex", "skills"), "al", "4.0.2");
    const custom = join(home, "custom");
    const roots = resolveSkillRoots({ home, cwd: home, env: { PI_CODING_AGENT_DIR: custom } });
    expect(roots).toEqual([
      ...DEFAULT_ROOTS.map((root) => join(home, root)),
      join(custom, "skills"),
    ]);
    expect(findInstalledSkill(roots, "al")).toEqual({
      root: join(home, ".claude", "skills"),
      version: "4.0.1",
      cliVersion: undefined,
    });
    expect(findInstalledSkill(roots, "alplan")).toBeUndefined();
  });

  it("deduplicates canonical roots without changing precedence and tolerates missing roots", () => {
    const home = temp();
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    symlinkSync(join(home, ".agents", "skills"), join(home, ".pi", "agent", "skills"));
    expect(resolveSkillRoots({ home, cwd: home, env: {} })).toEqual(
      DEFAULT_ROOTS.map((root) => join(home, root)),
    );
  });
});

describe("findInstalledSkill", () => {
  it.each([
    ["cli-version after version", '  version: "5.0.0"\n  cli-version: "0.23.1"'],
    ["cli-version before version", '  cli-version: "0.23.1"\n  version: "5.0.0"'],
  ])("reads version and cli-version apart: %s", (_case, fields) => {
    const root = temp();
    mkdirSync(join(root, "alspec"));
    writeFileSync(
      join(root, "alspec", "SKILL.md"),
      `---\nname: alspec\nmetadata:\n  author: Paleo\n${fields}\n---\nBody\n`,
    );
    expect(findInstalledSkill([root], "alspec")).toEqual({
      root,
      version: "5.0.0",
      cliVersion: "0.23.1",
    });
  });
});

function installSkill(root: string, name: string, version: string): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nmetadata:\n  version: "${version}"\n---\n`);
}

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "docmap-skills-"));
  dirs.push(dir);
  return dir;
}
