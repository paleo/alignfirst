import {
  existsSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  claimRuntime,
  claimRuntimeDisposal,
  releaseRuntimeResources,
  resolveWorkspaceStorage,
  withRegistryLock,
} from "@alignfirst/workspace";
import * as companionLocks from "../src/companion-registry-lock.js";
import {
  assertCompanionLifecycleAdmission,
  resolveProjectLayout,
  unregisterCompanion,
} from "../src/project-layout.js";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  configureGit,
  git,
  initRepository,
  layoutContextOf,
  makeTempDir,
  runMain,
  writeRegistry,
} from "./helpers.js";

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface DirRefusal {
  relation: string;
  args: string[];
  otherDir?: string;
  prepare?: (root: string, home: string) => void;
}

describe("companion register", () => {
  it("adds a companion to the original profile-only key and preserves the selection through removal", async () => {
    const { root, home, project } = makeHome();
    const alias = join(root, "project-alias");
    symlinkSync(project, alias);
    const assistant = { profile: "work" };
    writeRegistry(home, {
      projects: {
        [alias]: { assistant },
        "~/other": { assistant },
      },
    });
    const registered = await runMain(["companion", "register", "--dir", "chosen", "--create-dir"], {
      cwd: project,
      home,
    });
    expect(registered.code).toBe(0);
    expect(existsSync(join(rootOf(home), "chosen"))).toBe(true);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: {
        [alias]: { assistant, dir: "chosen" },
        "~/other": { assistant },
      },
    });
    const again = await runMain(["companion", "register", "--dir", "chosen"], {
      cwd: project,
      home,
    });
    expect(again.code).toBe(0);
    const removed = await runMain(["companion", "unregister", "--remove-dir"], {
      cwd: project,
      home,
    });
    expect(removed.code).toBe(0);
    expect(existsSync(join(rootOf(home), "chosen"))).toBe(false);
    const preserved = readFileSync(registryOf(home), "utf-8");
    expect(JSON.parse(preserved)).toEqual({
      projects: { [alias]: { assistant }, "~/other": { assistant } },
    });
    const noCompanion = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(noCompanion.code).toBe(1);
    expect(readFileSync(registryOf(home), "utf-8")).toBe(preserved);
  });

  it("validates bounds before adding a directory to a profile-only entry", async () => {
    const { home, project } = makeHome();
    const projects = {
      "~/projects/app": { assistant: { profile: "work" } },
      "~/other": { dir: "shared" },
    };
    writeRegistry(home, { projects });
    const before = readFileSync(registryOf(home), "utf-8");
    for (const dir of ["shared", "shared/nested", project, home]) {
      const result = await runMain(["companion", "register", "--dir", dir, "--create-dir"], {
        cwd: project,
        home,
      });
      expect(result.code).toBe(1);
      expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    }
  });
  it("creates the registry and registers the project, without its companion", async () => {
    const { home, project } = makeHome();
    const result = await runMain(["companion", "register"], { cwd: project, home });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: { "~/projects/app": { dir: "projects_app" } },
    });
    expect(existsSync(companionOf(home))).toBe(false);
  });

  it.each([
    [
      "relative to the companions directory",
      "team/app",
      (home: string) => join(home, ".alignfirst", "companions", "team", "app"),
    ],
    [
      "under the home directory",
      "~/companions/app",
      (home: string) => join(home, "companions", "app"),
    ],
    ["absolute", "", (home: string) => join(home, "abs", "app")],
  ])("writes --dir as given: %s", async (_form, value, resolved) => {
    const { home, project } = makeHome();
    const dir = value === "" ? resolved(home) : value;
    const result = await runMain(["companion", "register", "--dir", dir, "--create-dir"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(0);
    expect(existsSync(resolved(home))).toBe(true);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: { "~/projects/app": { dir } },
    });
    expect((await runMain(["config", "--json"], { cwd: project, home })).stdout).toContain(
      `"dir": ${JSON.stringify(resolved(home))}`,
    );
  });

  it("accepts an equal --dir on a registered project and refuses a different one", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects/app": { dir: "custom" } } });
    const custom = join(home, ".alignfirst", "companions", "custom");
    const same = await runMain(["companion", "register", "--dir", custom], { cwd: project, home });
    expect(same.code).toBe(0);
    expect(same.stdout).toContain(custom);

    const plain = await runMain(["companion", "register"], { cwd: project, home });
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain(custom);

    const other = await runMain(["companion", "register", "--dir", "other"], {
      cwd: project,
      home,
    });
    expect(other.code).toBe(1);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: { "~/projects/app": { dir: "custom" } },
    });
  });

  it("sets selections on an existing registration and keeps its other settings", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    const entry = {
      dir: "custom",
      items: { docs: "project" },
      assistant: { profile: "work" },
      extra: { nested: true },
    };
    writeRegistry(home, { projects: { "~/projects/app": entry } });
    const result = await runMain(
      ["companion", "register", "--default-location", "companion", "--item", ".plans=companion"],
      { cwd: project, home },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: {
        "~/projects/app": {
          ...entry,
          defaultLocation: "companion",
          items: { docs: "project", ".plans": "companion" },
        },
      },
    });
  });

  it.each(["_sessions=project", "_aligndev=companion"])(
    "rejects --item %s and leaves the registry unchanged",
    async (item) => {
      const { home, project } = makeHome();
      writeRegistry(home, { projects: { "~/projects/app": { dir: "custom" } } });
      const before = readFileSync(registryOf(home), "utf-8");
      const result = await runMain(["companion", "register", "--item", item], {
        cwd: project,
        home,
      });
      expect(result.code).toBe(1);
      expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    },
  );

  it("writes the new keys in place of the old ones of its entry only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    const other = { aligndev: { profile: "other" } };
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "custom",
          items: { ".plans": "companion", _aligndev: "companion" },
          aligndev: { profile: "work" },
        },
        "~/other": other,
      },
    });
    const result = await runMain(["companion", "register"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8")).projects).toEqual({
      "~/projects/app": {
        dir: "custom",
        items: { ".plans": "companion", _sessions: "companion" },
        assistant: { profile: "work" },
      },
      "~/other": other,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("creates the companion with --create-dir, even when registered", async () => {
    const { home, project } = makeHome();
    await runMain(["companion", "register"], { cwd: project, home });
    const result = await runMain(["companion", "register", "--create-dir"], { cwd: project, home });
    expect(result.code).toBe(0);
    expect(existsSync(companionOf(home))).toBe(true);
    const again = await runMain(["companion", "register"], { cwd: project, home });
    expect(again.stdout).toContain(companionOf(home));
  });

  it.each<DirRefusal>([
    { relation: "~ without a slash", args: ["--dir", "~app"] },
    { relation: "the companions root", args: ["--dir", "."] },
    { relation: "an ancestor of the companions root", args: ["--dir", "~/.alignfirst"] },
    { relation: "inside the project", args: ["--dir", "~/projects/app/companion"] },
    { relation: "an ancestor of the project", args: ["--dir", "~/projects"] },
    {
      relation: "the home directory, with the companions root elsewhere",
      args: ["--dir", "~/"],
      prepare: (root, home) => {
        mkdirSync(join(root, "store"));
        mkdirSync(join(home, ".alignfirst"));
        symlinkSync(join(root, "store"), rootOf(home));
      },
    },
    { relation: "another key's directory", args: ["--dir", "shared"], otherDir: "shared" },
    { relation: "inside another key's directory", args: ["--dir", "team/app"], otherDir: "team" },
    {
      relation: "an ancestor of another key's directory",
      args: ["--dir", "team"],
      otherDir: "team/other",
    },
    {
      relation: "the default, an ancestor of another key's directory",
      args: [],
      otherDir: "projects_app/other",
    },
  ])("refuses a companion directory that is $relation", async ({ args, otherDir, prepare }) => {
    const { root, home, project } = makeHome();
    prepare?.(root, home);
    if (otherDir !== undefined) writeRegistry(home, { projects: { "~/other": { dir: otherDir } } });
    const before = existsSync(registryOf(home))
      ? readFileSync(registryOf(home), "utf-8")
      : undefined;
    const result = await runMain(["companion", "register", ...args], { cwd: project, home });
    expect(result.code).toBe(1);
    if (before === undefined) expect(existsSync(registryOf(home))).toBe(false);
    else expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
  });

  it("registers the project beside an ancestor key, from a subdirectory", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects": { dir: "projects" } } });
    const registry = registryOf(home);
    mkdirSync(join(project, "src"));
    const result = await runMain(["companion", "register"], { cwd: join(project, "src"), home });
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(registry, "utf-8"))).toEqual({
      projects: { "~/projects": { dir: "projects" }, "~/projects/app": { dir: "projects_app" } },
    });
  });

  it("adds an absolute key for a project outside the home directory", async () => {
    const { root, home } = makeHome();
    const project = join(root, "elsewhere", "app");
    initRepository(project);
    const result = await runMain(["companion", "register"], { cwd: project, home });
    const key = realpathSync(project);
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf8")).projects[key]).toEqual({
      dir: key.slice(1).replaceAll("/", "_"),
    });
  });

  it("fails outside a git repository", async () => {
    const { root, home } = makeHome();
    const result = await runMain(["companion", "register"], { cwd: root, home });
    expect(result.code).toBe(1);
    expect(existsSync(join(home, ".alignfirst"))).toBe(false);
  });

  it("refuses to move the workspace storage while it owns resources", async () => {
    const { home, project } = makeHome();
    mkdirSync(join(project, ".plans"));
    writeFileSync(join(project, ".git", "info", "exclude"), "/.plans\n/.data/\n");
    const setup = await runMain(["workspace", "setup"], { cwd: project, home });
    expect(setup.code, setup.stderr).toBe(0);
    const move = ["companion", "register", "--default-location", "companion"];
    const refused = await runMain(move, { cwd: project, home });
    expect(refused.code).toBe(1);
    expect(existsSync(registryOf(home))).toBe(false);
    expect((await runMain(["workspace", "teardown"], { cwd: project, home })).code).toBe(0);
    const moved = await runMain(move, { cwd: project, home });
    expect(moved.code, moved.stderr).toBe(0);
    expect(resolveProjectLayout(project, layoutContextOf(home)).storage.in).toBe("companion");
  });
});

describe("companion unregister", () => {
  it("refuses active/failed resources even with force and retains clean runtime paths on plain unregister", async () => {
    const { home, project } = makeHome();
    const companion = companionOf(home);
    mkdirSync(join(companion, ".plans"), { recursive: true });
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "projects_app",
          defaultLocation: "companion",
          assistant: { profile: "work" },
          unrelated: 7,
        },
      },
    });
    const setup = await runMain(["workspace", "setup"], { cwd: project, home });
    expect(setup.code, setup.stderr).toBe(0);
    for (const flags of [[], ["--remove-dir", "--force"]]) {
      const refused = await runMain(["companion", "unregister", ...flags], { cwd: project, home });
      expect(refused.code).toBe(1);
      expect(existsSync(companion)).toBe(true);
    }
    const runtime = resolveProjectLayout(project, layoutContextOf(home)).storage.runtimeDir;
    expect((await runMain(["workspace", "teardown"], { cwd: project, home })).code).toBe(0);
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code, removed.stderr).toBe(0);
    expect(removed.stdout).toContain(runtime);
    expect(existsSync(runtime)).toBe(true);
    expect(JSON.parse(readFileSync(registryOf(home), "utf8")).projects["~/projects/app"]).toEqual({
      assistant: { profile: "work" },
      unrelated: 7,
    });
  });

  it("refuses to delete a companion in use when the caller's worktree moves during the command", async () => {
    const { root, home, project } = makeHome();
    const companion = companionOf(home);
    mkdirSync(join(companion, ".plans"), { recursive: true });
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", defaultLocation: "companion" } },
    });
    const setup = await runMain(["workspace", "setup"], { cwd: project, home });
    expect(setup.code, setup.stderr).toBe(0);
    const caller = join(root, "caller");
    git(project, "worktree", "add", "--quiet", "-b", "caller", caller);

    const lock = companionLocks.withCompanionRegistryLock;
    vi.spyOn(companionLocks, "withCompanionRegistryLock").mockImplementationOnce((...args) => {
      git(project, "worktree", "move", caller, join(root, "moved"));
      mkdirSync(caller);
      return lock(...args);
    });
    const refused = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
      cwd: caller,
      home,
    });
    expect(existsSync(join(root, "moved"))).toBe(true);
    expect(refused.code).toBe(1);
    expect(existsSync(join(companion, ".data/workspace-registry/workspaces.json"))).toBe(true);
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion?.dir).toBe(companion);
  });

  it("keeps registration when authorized directory deletion fails", async () => {
    const { home, project } = makeHome();
    await runMain(["companion", "register", "--create-dir"], { cwd: project, home });
    const bytes = readFileSync(registryOf(home), "utf8");
    writeFileSync(join(companionOf(home), "retained"), "evidence");
    chmodSync(companionOf(home), 0o500);
    try {
      const failed = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
        cwd: project,
        home,
      });
      expect(failed.code).toBe(1);
      expect(failed.stderr).toContain("EACCES");
    } finally {
      chmodSync(companionOf(home), 0o700);
    }
    expect(readFileSync(registryOf(home), "utf8")).toBe(bytes);
    expect(
      (
        await runMain(["companion", "unregister", "--remove-dir", "--force"], {
          cwd: project,
          home,
        })
      ).code,
    ).toBe(0);
  });

  it("leaves no removal claim when the companion directory is unreadable", async () => {
    const { home, project } = makeHome();
    const companion = companionOf(home);
    mkdirSync(companion, { recursive: true });
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", defaultLocation: "companion" } },
    });
    const bytes = readFileSync(registryOf(home), "utf8");
    chmodSync(companion, 0);
    try {
      const unregister = unregisterCompanion(project, layoutContextOf(home), {
        removeDir: false,
        force: false,
      });
      await expect(unregister).rejects.toThrow("EACCES");
    } finally {
      chmodSync(companion, 0o700);
    }
    expect(readFileSync(registryOf(home), "utf8")).toBe(bytes);
  });

  it("gates runtime-only prune after unregister inspects clean state", async () => {
    const { home, project } = makeHome();
    const companion = companionOf(home);
    mkdirSync(companion, { recursive: true });
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", defaultLocation: "companion" } },
    });
    const storage = resolveWorkspaceStorage(
      resolveProjectLayout(project, layoutContextOf(home)).storage,
      join(project, "..", "missing"),
    );
    const runtime = await claimRuntime(storage);
    if (!runtime) throw new Error("Expected external runtime");
    mkdirSync(storage.runtimeDir, { recursive: true });
    writeFileSync(join(storage.runtimeDir, "evidence"), "retained");
    await releaseRuntimeResources(storage, runtime.generation, "retain");
    const before = readFileSync(join(storage.registryDir, "workspaces.json"), "utf8");

    let release!: () => void;
    let entered!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inspected = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const lock = companionLocks.withCompanionRegistryLock;
    let calls = 0;
    vi.spyOn(companionLocks, "withCompanionRegistryLock").mockImplementation(async (...args) => {
      if (++calls === 2) {
        entered();
        await barrier;
      }
      return lock(...args);
    });
    const unregister = runMain(["companion", "unregister", "--remove-dir", "--force"], {
      cwd: project,
      home,
    });
    await inspected;
    try {
      const prune = await runMain(["workspace", "prune", "--json"], { cwd: project, home });
      expect(prune.code, prune.stderr).toBe(1);
      expect(prune.stdout).toBe("");
      expect(readFileSync(join(storage.registryDir, "workspaces.json"), "utf8")).toBe(before);
      expect(readFileSync(join(storage.runtimeDir, "evidence"), "utf8")).toBe("retained");
    } finally {
      release();
      const removed = await unregister;
      expect(removed.code, removed.stderr).toBe(0);
    }
    expect(existsSync(companion)).toBe(false);
  });

  it("rejects a stale disposal selection after plain unregister completes", async () => {
    const { home, project } = makeHome();
    mkdirSync(companionOf(home), { recursive: true });
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", defaultLocation: "companion" } },
    });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    const storage = resolveWorkspaceStorage(layout.storage, join(project, "..", "missing"));
    const runtime = await claimRuntime(storage);
    if (!runtime) throw new Error("Expected external runtime");
    await releaseRuntimeResources(storage, runtime.generation, "retain");
    const before = readFileSync(join(storage.registryDir, "workspaces.json"), "utf8");
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code, removed.stderr).toBe(0);
    await expect(
      claimRuntimeDisposal(storage, runtime.generation, () =>
        assertCompanionLifecycleAdmission(layoutContextOf(home), layout),
      ),
    ).rejects.toThrow();
    expect(readFileSync(join(storage.registryDir, "workspaces.json"), "utf8")).toBe(before);
  });

  it("gates setup while unregister waits for the selected runtime lock", async () => {
    const { home, project } = makeHome();
    const companion = companionOf(home);
    mkdirSync(join(companion, ".plans"), { recursive: true });
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", defaultLocation: "companion" } },
    });
    const storage = resolveProjectLayout(project, layoutContextOf(home)).storage;
    let release!: () => void;
    let entered!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holding = withRegistryLock(project, storage.registryDir, async () => {
      entered();
      await barrier;
    });
    await locked;
    const unregister = runMain(["companion", "unregister"], { cwd: project, home });
    await expect
      .poll(
        () =>
          JSON.parse(readFileSync(registryOf(home), "utf8")).projects["~/projects/app"].removalClaim
            ?.pid,
      )
      .toBe(process.pid);
    const setup = runMain(["workspace", "setup"], { cwd: project, home });
    release();
    await holding;
    const [removed, refused] = await Promise.all([unregister, setup]);
    expect(removed.code, removed.stderr).toBe(0);
    expect(refused.code).toBe(1);
    expect(existsSync(storage.runtimeDir)).toBe(false);
    const state = JSON.parse(readFileSync(join(storage.registryDir, "workspaces.json"), "utf8"));
    expect(state.workspaces).toEqual({});
    expect(state.runtimeOwners).toEqual({});
  });

  it("keeps combined entries unchanged on refusal and removes items while preserving profiles", async () => {
    const { home, project } = makeHome();
    const assistant = { profile: "work" };
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "projects_app",
          items: { docs: "companion" },
          assistant,
        },
      },
    });
    mkdirSync(join(companionOf(home), "docs"), { recursive: true });
    const before = readFileSync(registryOf(home), "utf-8");
    const refused = await runMain(["companion", "unregister", "--remove-dir"], {
      cwd: project,
      home,
    });
    expect(refused.code).toBe(1);
    expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: { "~/projects/app": { assistant } },
    });
  });
  it("keeps the profile under the new key when it removes an entry's old keys", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: {
        "~/projects/app": { dir: "projects_app", aligndev: { profile: "work" } },
        "~/other": { aligndev: { profile: "other" } },
      },
    });
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8")).projects).toEqual({
      "~/projects/app": { assistant: { profile: "work" } },
      "~/other": { aligndev: { profile: "other" } },
    });
  });

  it("removes the key and reports the orphaned companion directory", async () => {
    const { root, home, project } = makeHome();
    const companion = join(root, "companion");
    writeRegistry(home, {
      projects: {
        "~/other": { dir: "other" },
        "~/projects/app": { dir: companion, items: { docs: "companion" } },
      },
    });
    const registry = join(home, ".alignfirst", "companions", "registry.json");
    mkdirSync(join(companion, "docs"), { recursive: true });
    const result = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(companion);
    expect(JSON.parse(readFileSync(registry, "utf-8"))).toEqual({
      projects: { "~/other": { dir: "other" } },
    });
    expect(existsSync(join(companion, "docs"))).toBe(true);
  });

  it("fails when the project has no key of its own", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects": { dir: "projects" } } });
    const result = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(JSON.parse(readFileSync(registryOf(home), "utf8"))).toEqual({
      projects: { "~/projects": { dir: "projects" } },
    });
  });

  it("removes an empty companion directory with --remove-dir", async () => {
    const { home, project } = makeHome();
    await runMain(["companion", "register", "--create-dir"], { cwd: project, home });
    const result = await runMain(["companion", "unregister", "--remove-dir"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(0);
    expect(existsSync(companionOf(home))).toBe(false);
  });

  it("refuses a non-empty companion directory without --force, and changes nothing", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects/app": { dir: "projects_app" } } });
    mkdirSync(join(companionOf(home), "docs"), { recursive: true });
    writeFileSync(join(companionOf(home), "DEVELOPERS.md"), "");
    const result = await runMain(["companion", "unregister", "--remove-dir"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(1);
    expect(existsSync(join(companionOf(home), "docs"))).toBe(true);
    expect(existsSync(join(companionOf(home), "DEVELOPERS.md"))).toBe(true);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      projects: { "~/projects/app": { dir: "projects_app" } },
    });
  });

  it("deletes a non-empty companion directory with --force, not a symlink target", async () => {
    const { root, home, project } = makeHome();
    const workFiles = join(root, "work-files");
    mkdirSync(join(workFiles, "app"), { recursive: true });
    writeRegistry(home, { projects: { "~/projects/app": { dir: "projects_app" } } });
    mkdirSync(join(companionOf(home), "docs"), { recursive: true });
    symlinkSync(join(workFiles, "app"), join(companionOf(home), ".plans"));
    const result = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(0);
    expect(existsSync(companionOf(home))).toBe(false);
    expect(existsSync(join(workFiles, "app"))).toBe(true);
  });

  it("keeps a companion directory outside the companions root, even with --force", async () => {
    const { root, home, project } = makeHome();
    const companion = join(root, "companion");
    writeRegistry(home, { projects: { "~/projects/app": { dir: companion } } });
    mkdirSync(join(companion, "docs"), { recursive: true });
    const result = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
      cwd: project,
      home,
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(companion);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({ projects: {} });
    expect(existsSync(join(companion, "docs"))).toBe(true);
  });

  it.each([".", "~/.alignfirst", "team"])(
    "refuses to remove the companion directory %s, and changes nothing",
    async (dir) => {
      const { home, project } = makeHome();
      const projects = { "~/other": { dir: "team/other" }, "~/projects/app": { dir } };
      writeRegistry(home, { projects });
      mkdirSync(join(rootOf(home), "team", "other"), { recursive: true });
      const result = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
        cwd: project,
        home,
      });
      expect(result.code).toBe(1);
      expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({ projects });
      expect(existsSync(join(rootOf(home), "team", "other"))).toBe(true);
    },
  );

  it("refuses to remove a companion directory another key uses, even with --force", async () => {
    const { home, project } = makeHome();
    const companion = join(rootOf(home), "shared");
    writeRegistry(home, {
      projects: { "~/other": { dir: "shared" }, "~/projects/app": { dir: companion } },
    });
    mkdirSync(companion, { recursive: true });
    const result = await runMain(["companion", "unregister", "--remove-dir", "--force"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(1);
    expect(existsSync(companion)).toBe(true);
  });

  it("rejects --force without --remove-dir", async () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects/app": { dir: "projects_app" } } });
    const result = await runMain(["companion", "unregister", "--force"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(JSON.parse(readFileSync(registryOf(home), "utf8"))).toEqual({
      projects: { "~/projects/app": { dir: "projects_app" } },
    });
  });
});

describe("companion registry preservation", () => {
  it("round-trips a new registration without losing obsolete or unrelated settings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    const secret = "PRIVATE-EXTENSION-VALUE";
    const original = {
      root: secret,
      paths: { "~/legacy": { docs: true, extra: secret } },
      extra: { nested: [secret, null, false] },
      projects: {
        "~/other": {
          dir: "other",
          extra: { nested: secret },
          items: { docs: "project", extra: { nested: secret } },
          assistant: { profile: "other", extra: { nested: secret } },
        },
      },
    };
    writeRegistry(home, original);
    const registered = await runMain(["companion", "register"], { cwd: project, home });
    expect(registered.code).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      ...original,
      projects: { ...original.projects, "~/projects/app": { dir: "projects_app" } },
    });
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code).toBe(0);
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual(original);
    const before = readFileSync(registryOf(home), "utf-8");
    const report = await runMain(["config", "--json"], { cwd: project, home });
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout)).toMatchObject({ assistant: null, companion: null });
    expect(report.stdout).not.toContain(secret);
    expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    const warnings = warn.mock.calls.flat().join("\n");
    expect(warnings).toContain("projects[<entry>].items.extra");
    expect(warnings).toContain("projects[<entry>].assistant.extra");
    expect(warnings).not.toContain(secret);
    expect(warnings).not.toContain("~/other");
  });

  it("preserves __proto__ extension keys through profile-only registration and removal", async () => {
    const key = "__proto__";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { root, home, project } = makeHome();
    const alias = join(root, "project-alias");
    symlinkSync(project, alias);
    const extension = { [key]: { profile: "PRIVATE", polluted: true } };
    const assistant = { profile: "work", ...extension };
    const profileEntry = { assistant, ...extension };
    const original = {
      ...extension,
      projects: { [alias]: profileEntry, "~/other": { dir: "other", ...extension } },
    };
    writeRegistry(home, original);
    const registered = await runMain(["companion", "register", "--dir", "chosen"], {
      cwd: project,
      home,
    });
    expect(registered.code).toBe(0);
    const withCompanion = {
      ...original,
      projects: {
        ...original.projects,
        [alias]: {
          ...profileEntry,
          dir: "chosen",
          defaultLocation: "companion",
          items: { docs: "project", workspaceRuntime: "auto", ...extension },
        },
      },
    };
    expect(JSON.parse(readFileSync(registryOf(home), "utf-8"))).toEqual({
      ...original,
      projects: { ...original.projects, [alias]: { ...profileEntry, dir: "chosen" } },
    });
    writeRegistry(home, withCompanion);
    const before = readFileSync(registryOf(home), "utf-8");
    const again = await runMain(["companion", "register"], { cwd: project, home });
    expect(again.code).toBe(0);
    expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    const report = await runMain(["config", "--json"], { cwd: project, home });
    expect(report.code).toBe(0);
    const parsed = JSON.parse(report.stdout);
    expect(parsed.assistant).toEqual({ profile: "work" });
    expect(parsed.companion.items.docs).toBe("project");
    expect(parsed.companion.defaultLocation).toBe("companion");
    expect(parsed.selectionOrigins.docs).toBe("item");
    expect(parsed.selectionOrigins.workspaceRuntime).toBe("item");
    expect(parsed.selectionOrigins.alignfirst).toBe("defaultLocation");
    expect(Object.hasOwn(parsed.companion.items, key)).toBe(false);
    expect(report.stdout).not.toContain("PRIVATE");
    expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
    const removed = await runMain(["companion", "unregister"], { cwd: project, home });
    expect(removed.code).toBe(0);
    const remaining = JSON.parse(readFileSync(registryOf(home), "utf-8"));
    expect(remaining).toEqual(original);
    expect(Object.hasOwn(remaining, key)).toBe(true);
    expect(Object.hasOwn(remaining.projects[alias], key)).toBe(true);
    expect(Object.hasOwn(remaining.projects[alias].assistant, key)).toBe(true);
    expect(Object.getPrototypeOf(remaining)).toBe(Object.prototype);
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(warn.mock.calls.flat().join("\n")).not.toContain("PRIVATE");
  });

  it("rejects known-invalid settings before either mutation", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    writeRegistry(home, {
      paths: { "~/legacy": { docs: true } },
      extra: "PRIVATE",
      projects: { "~/projects/app": { dir: "app", items: { docs: "PRIVATE" } } },
    });
    const before = readFileSync(registryOf(home), "utf-8");
    for (const args of [
      ["companion", "register", "--dir", "chosen", "--create-dir"],
      ["companion", "unregister", "--remove-dir", "--force"],
    ]) {
      const result = await runMain(args, { cwd: project, home });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(registryOf(home));
      expect(result.stderr).not.toContain("PRIVATE");
      expect(readFileSync(registryOf(home), "utf-8")).toBe(before);
      expect(existsSync(join(rootOf(home), "chosen"))).toBe(false);
    }
  });
});

function rootOf(home: string): string {
  return join(home, ".alignfirst", "companions");
}

function registryOf(home: string): string {
  return join(rootOf(home), "registry.json");
}

function companionOf(home: string): string {
  return join(home, ".alignfirst", "companions", "projects_app");
}

function makeHome(): { root: string; home: string; project: string } {
  const root = realpathSync(makeTempDir("alignfirst-companion-add-"));
  dirs.push(root);
  configureGit(root);
  const home = join(root, "home");
  const project = join(home, "projects", "app");
  initRepository(project);
  return { root, home, project };
}
