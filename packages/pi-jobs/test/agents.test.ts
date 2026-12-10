import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverAgents } from "../src/agents.js";

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("agent discovery", () => {
  it("provides a generic bundled default profile without creating a user directory", () => {
    const dir = temporary();
    const agentDir = join(dir, "absent");
    expect(existsSync(agentDir)).toBe(false);
    const profile = discoverAgents({
      cwd: dir,
      agentDir,
      scope: "user",
      trusted: false,
    })("default");
    expect(profile).toMatchObject({
      name: "default",
      source: "bundled",
      tools: ["read", "bash", "edit", "write", "background"],
    });
    expect(existsSync(agentDir)).toBe(false);
  });

  it("resolves user then explicitly trusted project overrides deterministically", () => {
    const dir = temporary();
    profile(join(dir, "user", "agents"), "default", "tools: read, bash\nmodel: provider/profile");
    profile(join(dir, "project", ".pi", "agents"), "default", "tools: [read]");
    const options = { cwd: join(dir, "project"), agentDir: join(dir, "user"), trusted: true };
    expect(discoverAgents({ ...options, scope: "user" })("default")).toMatchObject({
      source: "user",
      model: "provider/profile",
      tools: ["read", "bash"],
    });
    expect(discoverAgents({ ...options, scope: "both" })("default")).toMatchObject({
      source: "project",
      tools: ["read"],
    });
    expect(discoverAgents({ ...options, scope: "project" })("default")).toMatchObject({
      source: "project",
    });
  });

  it("refuses project scope without trust", () => {
    expect(() => discoverAgents({ cwd: temporary(), scope: "both", trusted: false })).toThrow();
  });

  it.each(["tools: 42", "tools: 'read,,bash'", "model: 42"])(
    "rejects requested malformed restrictions: %s",
    (frontmatter) => {
      const dir = temporary();
      profile(join(dir, "agents"), "bad", frontmatter);
      const discover = discoverAgents({ cwd: dir, agentDir: dir, scope: "user", trusted: false });
      expect(discover("default").source).toBe("bundled");
      expect(() => discover("bad")).toThrow();
    },
  );

  it("rejects unknown names and duplicate names within one source", () => {
    const dir = temporary();
    profile(join(dir, "agents"), "duplicate", "tools: read");
    writeFileSync(
      join(dir, "agents", "other.md"),
      "---\nname: duplicate\ndescription: duplicate\n---\nprompt",
    );
    const discover = discoverAgents({ cwd: dir, agentDir: dir, scope: "user", trusted: false });
    expect(() => discover("missing")).toThrow();
    expect(() => discover("duplicate")).toThrow();
  });
});

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "pi-jobs-subagent-agents-"));
  directories.push(directory);
  return directory;
}

function profile(directory: string, name: string, frontmatter: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, `${name}.md`),
    `---\nname: ${name}\ndescription: fixture\n${frontmatter}\n---\nGeneric profile prompt.`,
  );
}
