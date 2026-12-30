import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { withRegistryLock } from "@alignfirst/workspace";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveMaxDurationMinutes } from "../src/commands/workspace.js";
import { resolveProjectLayout } from "../src/project-layout.js";
import {
  git,
  layoutContextOf,
  makeTempDir,
  runMain,
  writeRegistry,
  writeSettings,
} from "./helpers.js";
import {
  commit,
  removeWorkspaceFixtures,
  runWorkspace as run,
  workspaceFixture as fixture,
} from "./workspace-fixture.js";

afterEach(() => {
  vi.restoreAllMocks();
  removeWorkspaceFixtures();
});

describe("alignfirst workspace recipes", () => {
  it("prepares companion defaults without checkout runtime/plans placeholders or a runtime ignore rule", async () => {
    const fx = fixture();
    const companion = join(fx.root, "companion");
    mkdirSync(join(companion, ".plans"), { recursive: true });
    writeFileSync(join(fx.repo, ".gitignore"), "");
    commit(fx.repo);
    writeRegistry(fx.home, {
      projects: { [fx.repo]: { dir: companion, defaultLocation: "companion" } },
    });
    const nested = join(fx.repo, "nested");
    mkdirSync(nested);
    const setup = await runMain(
      ["workspace", "setup", "-c", "external", "--path", fx.target, "--json"],
      { cwd: nested, home: fx.home },
    );
    expect(setup.code, setup.stderr).toBe(0);
    const row = JSON.parse(setup.stdout).workspace;
    expect(row).toMatchObject({ recipe: "defaults", preparation: "ready", runtimeState: "active" });
    expect(row.runtimeDir.startsWith(join(companion, ".data/worktrees/"))).toBe(true);
    for (const tree of [fx.repo, fx.target]) {
      expect(existsSync(join(tree, ".data"))).toBe(false);
    }
    expect(existsSync(join(fx.target, ".plans"))).toBe(false);
    expect(existsSync(join(row.runtimeDir, "workspace-registry"))).toBe(false);
    expect(readFileSync(join(fx.target, ".gitignore"), "utf8")).toBe("");
    const registry = join(companion, ".data/workspace-registry/workspaces.json");
    const previous = Object.values(JSON.parse(readFileSync(registry, "utf8")).runtimeOwners);
    expect((await run(fx, ["teardown", fx.target])).code).toBe(0);
    const readopted = await run(fx, ["setup", "--path", fx.target]);
    expect(readopted.code, readopted.stderr).toBe(0);
    expect(Object.values(JSON.parse(readFileSync(registry, "utf8")).runtimeOwners)).not.toEqual(
      previous,
    );
    symlinkSync(row.runtimeDir, join(fx.repo, ".local"));
    const overlapping = await run(fx, ["setup"]);
    expect(overlapping.code).toBe(1);
  });

  it("uses companion recipes in target cwd and refuses source substitution before cleanup", async () => {
    const fx = fixture();
    const companion = join(fx.root, "companion");
    const marker = join(fx.root, "purged");
    mkdirSync(companion);
    const recipe = {
      schemaVersion: 1,
      workspace: {
        preSetup: [
          {
            name: "record cwd",
            run: [
              process.execPath,
              "-e",
              "require('fs').writeFileSync('selected-cwd', process.cwd())",
            ],
          },
        ],
        purge: [
          {
            name: "record purge",
            run: [
              process.execPath,
              "-e",
              `require('fs').writeFileSync(${JSON.stringify(marker)}, process.cwd())`,
            ],
          },
        ],
      },
    };
    writeFileSync(join(companion, "alignfirst.json"), JSON.stringify(recipe));
    const select = (source: "project" | "companion") =>
      writeRegistry(fx.home, {
        projects: {
          [fx.repo]: { dir: companion, items: { alignfirst: source, ".plans": "project" } },
        },
      });
    select("companion");
    const setup = await run(fx, ["setup", "-c", "topic", "--path", fx.target, "--json"]);
    expect(setup.code, setup.stderr).toBe(0);
    expect(readFileSync(join(fx.target, "selected-cwd"), "utf8")).toBe(fx.target);
    const registry = join(fx.repo, ".data/workspace-registry/workspaces.json");
    const bytes = readFileSync(registry);
    expect(Object.values(JSON.parse(bytes.toString()).workspaces)).toEqual([
      expect.objectContaining({
        recipe: { kind: "manifest", file: "alignfirst.json", in: "companion" },
      }),
    ]);
    writeFileSync(join(fx.target, "alignfirst.json"), JSON.stringify(recipe));
    select("project");
    const refused = await run(fx, ["teardown", fx.target, "--json"]);
    expect(refused.code).toBe(1);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(registry)).toEqual(bytes);
    select("companion");
    rmSync(join(companion, "alignfirst.json"));
    writeFileSync(join(companion, "alignfirst.jsonc"), JSON.stringify(recipe));
    const cleaned = await run(fx, ["teardown", fx.target, "--json"]);
    expect(cleaned.code, cleaned.stderr).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe(fx.target);
    expect(existsSync(join(companion, ".data"))).toBe(false);
  });

  it("keeps help independent of Git, plans and malformed project configuration", async () => {
    const dir = makeTempDir("alignfirst-workspace-help-");
    try {
      writeFileSync(join(dir, "alignfirst.json"), "{broken");
      for (const args of [
        ["workspace", "--help"],
        ["dev", "--help"],
      ]) {
        const result = await runMain(args, { cwd: dir, home: dir });
        expect(result.code, result.stderr).toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails dev up when the inherited defaultMaxDurationMinutes setting is invalid", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fx = fixture();
    writeFileSync(
      join(fx.repo, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        devServer: {
          servers: [
            {
              kind: "spawn",
              name: "app",
              exec: { run: "echo ready; exec sleep 60" },
              ready: { log: "ready" },
            },
          ],
        },
      }),
    );
    writeSettings(fx.home, { devServer: { defaultMaxDurationMinutes: 0 } });
    const result = await runMain(["dev", "up"], { cwd: fx.repo, home: fx.home });
    try {
      expect(result.code).toBe(1);
      expect(existsSync(join(fx.repo, ".data"))).toBe(false);
    } finally {
      if (result.code === 0) await runMain(["dev", "down"], { cwd: fx.repo, home: fx.home });
    }
  });

  it("resolves maxDurationMinutes without reading the machine default unless omitted", () => {
    const unused = vi.fn(() => 90);
    expect(resolveMaxDurationMinutes(30, unused)).toBe(30);
    expect(resolveMaxDurationMinutes("unlimited", unused)).toBeUndefined();
    expect(unused).not.toHaveBeenCalled();

    const fallback = vi.fn(() => 90);
    expect(resolveMaxDurationMinutes(undefined, fallback)).toBe(90);
    expect(fallback).toHaveBeenCalledOnce();
  });
});

describe("workspace admission", () => {
  it("refuses a selection changed during a setup that targets another worktree from a linked one", async () => {
    const fx = fixture();
    const caller = join(fx.root, "caller");
    git(fx.repo, "worktree", "add", "--quiet", "-b", "caller", caller);
    const { storage } = resolveProjectLayout(fx.repo, layoutContextOf(fx.home));
    const setupArgs = ["setup", "-c", "topic", "--path", fx.target];

    const setup = await withRegistryLock(fx.repo, storage.registryDir, async () => {
      const pending = run(fx, setupArgs, caller);
      // The checkout appears once the setup has resolved the layout of its caller.
      await expect.poll(() => existsSync(join(fx.target, ".git"))).toBe(true);
      writeRegistry(fx.home, {
        projects: { [fx.repo]: { dir: join(fx.root, "companion"), defaultLocation: "companion" } },
      });
      return { pending };
    });
    const refused = await setup.pending;
    expect(refused.code).toBe(1);
    const registry = join(storage.registryDir, "workspaces.json");
    expect(JSON.parse(readFileSync(registry, "utf8")).workspaces).toEqual({});

    writeRegistry(fx.home, { projects: {} });
    const admitted = await run(fx, ["setup", "--path", fx.target], caller);
    expect(admitted.code, admitted.stderr).toBe(0);
  });
});

describe("legacy runtime warning", () => {
  it.each([
    ["workspace", "list", "--json"],
    ["dev", "down"],
  ])("names the upgrade topic on stderr for `%s %s` in a legacy clone only", async (...args) => {
    const current = fixture();
    const legacy = fixture();
    writeFileSync(join(legacy.repo, ".gitignore"), "/.plans\n/.local-wt/\n");
    commit(legacy.repo);
    mkdirSync(join(legacy.repo, ".local-wt/workspace-registry"), { recursive: true });
    const results = [
      await runMain(args, { cwd: current.repo, home: current.home }),
      await runMain(args, { cwd: legacy.repo, home: legacy.home }),
    ];
    for (const result of results) expect(result.code, result.stderr).toBe(0);
    expect(results.map(({ stderr }) => stderr.includes("setup guide upgrade-data-dir"))).toEqual([
      false,
      true,
    ]);
    if (args.includes("--json")) expect(() => JSON.parse(results[1].stdout)).not.toThrow();
  });
});

describe("workspace JSON documents read by the assistant playbook", () => {
  it("returns one cleanup document and keeps unprepared removal separate from registration", async () => {
    const fx = fixture();
    expect((await run(fx, ["setup", "-c", "topic", "--path", fx.target])).code).toBe(0);
    rmSync(join(fx.repo, ".plans"), { recursive: true });
    const teardown = await run(fx, ["teardown", fx.target, "--json"]);
    expect(teardown.code, teardown.stderr).toBe(0);
    expect(JSON.parse(teardown.stdout)).toEqual({
      mainWorktree: fx.repo,
      path: fx.target,
      name: "external target",
      operation: "teardown",
      completed: true,
    });
    expect(existsSync(fx.target)).toBe(true);
    const removed = await run(fx, ["remove", fx.target, "--json"]);
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout)).toEqual({
      mainWorktree: fx.repo,
      path: fx.target,
      name: null,
      operation: "remove",
      completed: true,
    });
    expect(git(fx.repo, "branch", "--list", "topic")).toContain("topic");
    mkdirSync(join(fx.repo, ".plans"));
    expect((await run(fx, ["setup", "-c", "orphan", "--path", fx.target])).code).toBe(0);
    rmSync(fx.target, { recursive: true });
    const pruned = await run(fx, ["prune", "--json"]);
    expect(pruned.code, pruned.stderr).toBe(0);
    expect(JSON.parse(pruned.stdout)).toEqual({
      mainWorktree: fx.repo,
      pruned: [{ path: fx.target, name: "external target" }],
    });
  });

  it("completes default detached setup synchronously without an empty finalizer", async () => {
    const fx = fixture();
    const result = await run(fx, ["setup", "-c", "topic", "--path", fx.target, "-d", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      mainWorktree: fx.repo,
      workspace: {
        path: fx.target,
        name: "external target",
        branch: "topic",
        main: false,
        exists: true,
        locked: false,
        prunable: false,
        preparation: "ready",
        recipe: "defaults",
        ports: {},
        devSetupFailure: null,
        runtimeDir: join(fx.target, ".data"),
        runtimeState: null,
      },
    });
    expect(realpathSync(join(fx.target, ".plans"))).toBe(join(fx.repo, ".plans"));
    expect(realpathSync(join(fx.target, ".data/workspace-registry"))).toBe(
      join(fx.repo, ".data/workspace-registry"),
    );
    expect(git(fx.target, "status", "--porcelain")).toBe("");
    const entered = await run(fx, ["setup", "-c", "other", "--enter", "--json"]);
    expect(entered.code).toBe(1);
    expect(entered.stdout).toBe("");
  });
});
