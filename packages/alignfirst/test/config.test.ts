import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  configureGit,
  initRepository,
  makeCompanionProject,
  makeTempDir,
  runMain,
  writeRegistry,
} from "./helpers.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("config command", () => {
  it.each([
    {
      name: "legacy-only settings",
      reference: { developerInstructions: "legacy.md" },
      item: { developerInstructions: "companion" },
      expectedFile: "legacy.md",
      expectedLocation: "companion",
    },
    {
      name: "canonical settings over conflicting legacy settings",
      reference: {
        developerInstructions: "legacy.md",
        assistantInstructionsFile: "canonical.md",
      },
      item: { developerInstructions: "companion", assistantInstructionsFile: "project" },
      expectedFile: "canonical.md",
      expectedLocation: "project",
    },
    {
      name: "canonical settings over invalid legacy settings",
      reference: { developerInstructions: false, assistantInstructionsFile: "canonical.md" },
      item: { developerInstructions: false, assistantInstructionsFile: "project" },
      expectedFile: "canonical.md",
      expectedLocation: "project",
    },
  ])("reports canonical names for $name without rewriting authored files", async (settings) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { root, home, project, companion } = makeCompanionProject({
      alignfirst: "project",
      ...settings.item,
    });
    dirs.push(root);
    const configPath = join(project, "alignfirst.jsonc");
    const configText = `{/* authored */ "schemaVersion":1,${JSON.stringify(settings.reference).slice(1, -1)},}`;
    writeFileSync(configPath, configText);
    const registry = join(home, ".alignfirst", "companions", "registry.json");
    const registryText = readFileSync(registry, "utf8");
    const result = await runMain(["config", "--json"], { cwd: project, home });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const expectedRoot = settings.expectedLocation === "project" ? project : companion;
    expect(JSON.parse(result.stdout)).toMatchObject({
      config: { assistantInstructionsFile: settings.expectedFile },
      companion: { items: { assistantInstructionsFile: settings.expectedLocation } },
      locations: {
        assistantInstructionsFile: {
          path: join(expectedRoot, settings.expectedFile),
          in: settings.expectedLocation,
          exists: false,
        },
      },
      selectionOrigins: { assistantInstructionsFile: "item" },
    });
    expect(result.stdout).not.toContain('"developerInstructions"');
    expect(warn).toHaveBeenCalled();
    expect(readFileSync(configPath, "utf8")).toBe(configText);
    expect(readFileSync(registry, "utf8")).toBe(registryText);
  });

  it("reports missing families without creating files", async () => {
    const cwd = temp();
    const before = readdirSync(cwd);
    const result = await runMain(["config", "--json"], { cwd });
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      source: null,
      config: null,
      companion: null,
      assistant: null,
      workspace: {
        location: { path: join(cwd, "alignfirst.json"), in: "project", exists: false },
        schemaVersion: null,
        portRange: null,
        hasDevServer: false,
      },
      locations: {
        alignfirst: { path: join(cwd, "alignfirst.json"), in: "project", exists: false },
      },
    });
    expect(report).not.toHaveProperty("cli");
    expect(readdirSync(cwd)).toEqual(before);
  });

  it.each([
    { clone: "current", runtime: ".data" },
    { clone: "legacy", runtime: ".local-wt" },
  ])("reports the $runtime runtime paths of a $clone clone", async ({ clone, runtime }) => {
    const cwd = temp();
    if (clone === "legacy")
      mkdirSync(join(cwd, ".local-wt/workspace-registry"), { recursive: true });
    const result = await runMain(["config", "--json"], { cwd });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).workspace).toMatchObject({
      registryDir: join(cwd, runtime, "workspace-registry"),
      runtimeDir: join(cwd, runtime),
    });
  });

  it("accepts the published manifest example", async () => {
    const root = temp();
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(home);
    mkdirSync(project);
    const path = join(project, "alignfirst.json");
    cpSync(new URL("../templates/setup/examples/alignfirst.json", import.meta.url), path);
    const result = await runMain(["config", "--json"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      config: { schemaVersion: 1 },
      workspace: {
        location: { path },
        schemaVersion: 1,
        portRange: { first: 8100, last: 8199 },
        hasDevServer: true,
      },
    });
    expect(report.config.assistantInstructionsFile).toBeUndefined();
    expect(report.config.devServer.maxConcurrentDevServers).toEqual({
      env: "PROJECT_DEV_LIMIT",
      default: 5,
    });
    expect(report.config.devServer.servers[0].error).toEqual({ preset: "node" });
  });

  it("reports authored recipes from the worktree root without executing commands or reading environment", async () => {
    const cwd = temp();
    configureGit(cwd);
    initRepository(cwd);
    const nested = join(cwd, "packages", "app");
    mkdirSync(nested, { recursive: true });
    const sentinel = join(cwd, "executed");
    writeFileSync(
      join(cwd, "alignfirst.jsonc"),
      JSON.stringify({
        schemaVersion: 1,
        conventions: { ticketIdPattern: "^TASK-\\d+$" },
        workspace: {
          finalize: [{ name: "sentinel", run: `touch '${sentinel}'`, env: { SECRET: "PRIVATE" } }],
        },
        devServer: {
          ports: { first: 8100, last: 8199, declare: ["api"] },
          servers: [
            {
              kind: "spawn",
              name: "api",
              exec: { run: ["python", "app.py"], env: { SECRET: "PRIVATE" } },
              port: "api",
              ready: { log: "ready" },
            },
          ],
        },
      }),
    );
    const result = await runMain(["config", "--json"], {
      cwd: nested,
      env: { INHERITED_SECRET: "NOT_AUTHORED" },
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      source: "project",
      workspace: {
        location: { path: join(cwd, "alignfirst.jsonc"), in: "project", exists: true },
        schemaVersion: 1,
        portRange: { first: 8100, last: 8199 },
        hasDevServer: true,
      },
      locations: { alignfirst: { path: join(cwd, "alignfirst.jsonc") } },
    });
    expect(result.stdout).toContain("PRIVATE");
    expect(result.stdout).toContain("touch");
    expect(result.stdout).not.toContain("NOT_AUTHORED");
    expect(existsSync(sentinel)).toBe(false);
    expect(existsSync(join(cwd, ".data"))).toBe(false);
  });

  it("selects the whole merged family independently of profile and reports conventions-only capability", async () => {
    const { root, home, project, companion } = makeCompanionProject(
      { alignfirst: "companion" },
      "work",
    );
    dirs.push(root);
    mkdirSync(companion, { recursive: true });
    writeFileSync(join(companion, "alignfirst.jsonc"), '{"schemaVersion":1}');
    writeFileSync(join(project, "alignfirst.json"), '{"INVALID":true}');
    const result = await runMain(["config", "--json"], { cwd: project, home });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      source: "companion",
      assistant: { profile: "work" },
      companion: { dir: companion, items: { alignfirst: "companion" } },
      locations: {
        alignfirst: { path: join(companion, "alignfirst.jsonc"), in: "companion", exists: true },
      },
      workspace: {
        location: { path: join(companion, "alignfirst.jsonc"), in: "companion", exists: true },
        schemaVersion: 1,
        portRange: null,
        hasDevServer: false,
      },
    });
  });

  it("reports companion recipes and external runtime destinations without creating storage", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      alignfirst: "companion",
      workspaceRuntime: "companion",
    });
    dirs.push(root);
    mkdirSync(companion, { recursive: true });
    const authored = {
      schemaVersion: 1,
      devServer: {
        ports: { first: 28100, last: 28199, declare: ["app"] },
        servers: [
          {
            kind: "spawn",
            name: "app",
            exec: { run: ["false"], env: { LITERAL: "authored" } },
            ready: { log: "ready" },
          },
        ],
      },
    };
    writeFileSync(join(companion, "alignfirst.json"), JSON.stringify(authored));
    writeFileSync(join(project, "alignfirst.json"), '{"notSelected":true}');
    const result = await runMain(["config", "--json"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      source: "companion",
      config: authored,
      selectionOrigins: {
        alignfirst: "item",
        workspaceRuntime: "item",
        assistantInstructionsFile: "builtin",
      },
      locations: {
        assistantInstructionsFile: {
          path: join(companion, "ASSISTANTS.md"),
          in: "companion",
          exists: false,
        },
        workspaceRuntime: { in: "companion", exists: false },
      },
      workspace: {
        location: { path: join(companion, "alignfirst.json"), in: "companion", exists: true },
        portRange: { first: 28100, last: 28199 },
        hasDevServer: true,
        registryDir: join(companion, ".data/workspace-registry"),
      },
    });
    expect(report.workspace.runtimeDir).toBe(report.locations.workspaceRuntime.path);
    expect(report.workspace.runtimeDir).toMatch(/\/worktrees\/app-[a-f0-9]{64}$/);
    expect(existsSync(join(companion, ".data"))).toBe(false);
    expect(existsSync(join(project, ".data"))).toBe(false);
  });

  it("reports a profile-only selection without creating a companion", async () => {
    const home = temp();
    configureGit(home);
    const project = join(home, "app");
    initRepository(project);
    writeRegistry(home, { projects: { "~/app": { assistant: { profile: "work" } } } });
    const before = readdirSync(project);
    const result = await runMain(["config", "--json"], { cwd: project, home });
    expect(JSON.parse(result.stdout)).toMatchObject({
      companion: null,
      assistant: { profile: "work" },
    });
    expect(readdirSync(project)).toEqual(before);
    expect(readdirSync(join(home, ".alignfirst", "companions"))).toEqual(["registry.json"]);
  });

  it("reports each directory of a batch in order, isolating a failed one", async () => {
    const root = temp();
    configureGit(root);
    const valid = join(root, "valid");
    const broken = join(root, "broken");
    initRepository(valid);
    initRepository(broken);
    writeFileSync(join(valid, "alignfirst.json"), '{"schemaVersion":1}');
    writeFileSync(join(broken, "alignfirst.json"), "{}");
    const single = await runMain(["config", "--json"], { cwd: valid });
    const result = await runMain(["config", "--json", "valid", broken], { cwd: root });
    expect(result.code).toBe(0);
    const { reports } = JSON.parse(result.stdout);
    expect(reports).toHaveLength(2);
    expect(reports[0]).toEqual({ path: valid, report: JSON.parse(single.stdout) });
    expect(reports[1]).toEqual({ path: broken, error: expect.any(String) });
  });

  it("rejects a directory without --json", async () => {
    const cwd = temp();
    const result = await runMain(["config", cwd], { cwd });
    expect(result.code).toBe(1);
  });
});

function temp(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}
