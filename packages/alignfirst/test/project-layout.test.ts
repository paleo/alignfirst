import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  registryPath,
  resolveProjectLayout,
  separateSessionTree,
  sharedCompanionDirs,
  nestedCompanionDirs,
  strayRegistryKeys,
} from "../src/project-layout.js";
import {
  alignfirstHomeOf,
  configureGit,
  git,
  initRepository,
  layoutContextOf,
  makeTempDir,
  writeRegistry,
} from "./helpers.js";

const dirs: string[] = [];
const sharedDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  for (const dir of sharedDirs) rmSync(dir, { recursive: true, force: true });
});

describe("project layout", () => {
  it("resolves every item in the project without a registry", () => {
    const { home, project } = makeHome();
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.companion).toBeNull();
    expect(layout.assistant).toBeNull();
    expect(layout.locations[".plans"]).toEqual({
      path: join(project, ".plans"),
      in: "project",
      exists: false,
    });
    expect(layout.locations._sessions).toEqual(layout.locations[".plans"]);
  });

  it("reads the old registry keys aligndev and items._aligndev silently", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          items: { ".plans": "companion", _aligndev: "companion" },
          aligndev: { profile: "work" },
        },
      },
    });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.assistant).toEqual({ profile: "work" });
    expect(layout.companion?.items._sessions).toBe("companion");
    expect(warn).not.toHaveBeenCalled();
  });

  it("prefers the new registry keys over their old names", () => {
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          items: { ".plans": "companion", _aligndev: "companion", _sessions: "auto" },
          aligndev: { profile: "old" },
          assistant: { profile: "new" },
        },
      },
    });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.assistant).toEqual({ profile: "new" });
    expect(layout.companion?.items._sessions).toBe("auto");
  });

  it("resolves only the selected family, including from nested and linked worktrees", () => {
    const { home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "app");
    mkdirSync(companion, { recursive: true });
    writeFileSync(join(project, "alignfirst.jsonc"), '{"schemaVersion":1}');
    writeFileSync(join(companion, "alignfirst.json"), '{"schemaVersion":1}');
    writeFileSync(join(companion, "alignfirst.jsonc"), '{"schemaVersion":1}');
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "app", items: { alignfirst: "project" } } },
    });
    const nested = join(project, "packages", "app");
    mkdirSync(nested, { recursive: true });
    expect(resolveProjectLayout(nested, layoutContextOf(home)).locations.alignfirst).toEqual({
      path: join(project, "alignfirst.jsonc"),
      in: "project",
      exists: true,
    });
    const linked = join(home, "linked");
    git(project, "worktree", "add", "--quiet", "-b", "feature", linked);
    writeFileSync(join(linked, "alignfirst.json"), '{"schemaVersion":1}');
    expect(resolveProjectLayout(linked, layoutContextOf(home)).locations.alignfirst.path).toBe(
      join(linked, "alignfirst.json"),
    );
    writeRegistry(home, { projects: { "~/projects/app": { dir: "app" } } });
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
    rmSync(join(companion, "alignfirst.json"));
    expect(resolveProjectLayout(project, layoutContextOf(home)).locations.alignfirst.path).toBe(
      join(companion, "alignfirst.jsonc"),
    );
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "app", items: { alignfirst: "project" } } },
    });
    writeFileSync(join(project, "alignfirst.json"), '{"schemaVersion":1}');
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
  });

  it("does not interpret the obsolete registry item as a family selection", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "app");
    mkdirSync(companion, { recursive: true });
    writeFileSync(join(project, "alignfirst.json"), '{"schemaVersion":1}');
    writeFileSync(join(companion, "alignfirst.jsonc"), '{"schemaVersion":1}');
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "app", items: { ".alignfirst.json": "project" } } },
    });
    expect(resolveProjectLayout(project, layoutContextOf(home)).locations.alignfirst.in).toBe(
      "companion",
    );
    expect(warn).toHaveBeenCalled();
  });

  it("retains broken config links as selected failures rather than absence", () => {
    const { home, project } = makeHome();
    symlinkSync(join(project, "missing"), join(project, "alignfirst.jsonc"));
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
    writeFileSync(join(project, "alignfirst.json"), '{"schemaVersion":1}');
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
  });

  it("warns at every settings level, redacts map keys and leaves the registry unchanged", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    const secret = "PRIVATE-SETTING-VALUE";
    writeRegistry(home, {
      root: secret,
      paths: { [secret]: { docs: true } },
      extra: { nested: secret },
      projects: {
        "~/projects/app": {
          dir: "app",
          extra: secret,
          items: { docs: "project", extra: secret },
          assistant: { profile: "work", extra: secret },
        },
        [`~/${secret}`]: { assistant: { profile: "other", extra: secret } },
      },
    });
    const before = readFileSync(registryPath(alignfirstHomeOf(home)), "utf-8");
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.assistant).toEqual({ profile: "work" });
    expect(layout.companion?.items.docs).toBe("project");
    expect(layout.companion?.items).not.toHaveProperty("extra");
    expect(warn).toHaveBeenCalledTimes(7);
    const warnings = warn.mock.calls.flat().join("\n");
    for (const field of [
      "root",
      "paths",
      "extra",
      "projects[<entry>].extra",
      "projects[<entry>].items.extra",
      "projects[<entry>].assistant.extra",
    ])
      expect(warnings).toContain(field);
    expect(warnings).not.toContain(secret);
    expect(warnings).not.toContain("~/projects/app");
    expect(readFileSync(registryPath(alignfirstHomeOf(home)), "utf-8")).toBe(before);
  });

  it("ignores obsolete paths even when projects is absent, but still requires projects", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    writeRegistry(home, { paths: { "~/projects/app": { docs: true } } });
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
    expect(warn).toHaveBeenCalled();
    writeRegistry(home, { paths: "PRIVATE", projects: {} });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion).toBeNull();
  });

  it("does not treat project-map keys or supported item names as unknown settings", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          items: {
            alignfirst: "project",
            ".alignfirst-instructions": "auto",
            assistantInstructionsFile: "companion",
            workspaceRuntime: "auto",
            docs: "project",
            ".plans": "project",
            _sessions: "companion",
          },
        },
        "/other/path": { assistant: { profile: "work" } },
      },
    });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns when resolving the legacy registry item even when the canonical item wins", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          items: { developerInstructions: "companion", assistantInstructionsFile: "project" },
        },
      },
    });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.companion?.items.assistantInstructionsFile).toBe("project");
    expect(layout.companion?.items).not.toHaveProperty("developerInstructions");
    expect(warn).toHaveBeenCalled();
  });

  it.each([null, false, "", "invalid"])(
    "rejects an invalid canonical registry selection without using the legacy item %#",
    (assistantInstructionsFile) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { home, project } = makeHome();
      writeRegistry(home, {
        projects: {
          "~/projects/app": {
            dir: "app",
            items: { assistantInstructionsFile, developerInstructions: "companion" },
          },
        },
      });
      const before = readFileSync(registryPath(alignfirstHomeOf(home)), "utf8");
      expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow(
        "assistantInstructionsFile",
      );
      expect(warn).toHaveBeenCalled();
      expect(readFileSync(registryPath(alignfirstHomeOf(home)), "utf8")).toBe(before);
    },
  );

  it("still validates known values and semantics when unknown settings are present", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, project } = makeHome();
    for (const entry of [
      { dir: "app", items: { docs: "PRIVATE" } },
      { dir: "app", items: { _sessions: "companion" } },
    ]) {
      writeRegistry(home, { extra: "PRIVATE", projects: { "~/projects/app": entry } });
      expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
      expect(() => resolveProjectLayout(project, layoutContextOf(home))).not.toThrow("PRIVATE");
    }
    expect(warn).toHaveBeenCalled();
  });

  describe("invalid registry file", () => {
    let shared: HomeFixture;

    beforeAll(() => {
      shared = makeHome(sharedDirs);
      mkdirSync(join(shared.home, ".alignfirst", "companions"), { recursive: true });
    });

    it.each([
      ["broken JSON", "{"],
      ["a non-object file", JSON.stringify(null)],
      ["missing projects", JSON.stringify({})],
      ["a non-object entry", JSON.stringify({ projects: { "~/p": null } })],
      ["an entry without dir or assistant", JSON.stringify({ projects: { "~/p": {} } })],
      ["items without dir", JSON.stringify({ projects: { "~/p": { items: {} } } })],
      [
        "a blank profile",
        JSON.stringify({ projects: { "~/p": { assistant: { profile: "  " } } } }),
      ],
      ["a NUL in dir", JSON.stringify({ projects: { "~/p": { dir: "a\u0000b" } } })],
      ["a dir starting with ~ but not ~/", JSON.stringify({ projects: { "~/p": { dir: "~x" } } })],
      [
        "a project selection of _sessions",
        JSON.stringify({ projects: { "~/p": { dir: "p", items: { _sessions: "project" } } } }),
      ],
      ["a relative key", JSON.stringify({ projects: { "p/q": { dir: "q" } } })],
    ])("rejects %s", (_case, content) => {
      writeFileSync(registryPath(alignfirstHomeOf(shared.home)), content);
      expect(() => resolveProjectLayout(shared.project, layoutContextOf(shared.home))).toThrow(
        registryPath(alignfirstHomeOf(shared.home)),
      );
    });
  });

  it("shares a profile-only selection through symlink keys and linked worktrees without redirecting files", () => {
    const { root, home, project } = makeHome();
    const linked = join(root, "linked");
    git(project, "worktree", "add", "--quiet", "-b", "feature", linked);
    const alias = join(root, "alias");
    symlinkSync(project, alias);
    const baseline = resolveProjectLayout(linked, layoutContextOf(home));
    symlinkSync(join(root, "missing-plans"), join(linked, ".plans"));
    writeRegistry(home, {
      projects: {
        [alias]: { assistant: { profile: "unprovisioned-profile" } },
        "~/gone": { assistant: { profile: "work" } },
      },
    });
    const before = readdirSync(join(home, ".alignfirst", "companions"));
    const layout = resolveProjectLayout(linked, layoutContextOf(home));
    expect(layout.assistant).toEqual({ profile: "unprovisioned-profile" });
    expect(resolveProjectLayout(project, layoutContextOf(home)).assistant).toEqual(
      layout.assistant,
    );
    expect(layout.companion).toBeNull();
    expect(layout.locations).toEqual({
      ...baseline.locations,
      ".plans": { path: join(linked, ".plans"), in: "project", exists: true },
      _sessions: { path: join(linked, ".plans"), in: "project", exists: true },
    });
    expect(separateSessionTree(layout)).toBeUndefined();
    expect(sharedCompanionDirs(layoutContextOf(home))).toEqual([]);
    expect(nestedCompanionDirs(layoutContextOf(home))).toEqual([]);
    expect(strayRegistryKeys(layoutContextOf(home))).toEqual(["~/gone"]);
    expect(readdirSync(join(home, ".alignfirst", "companions"))).toEqual(before);
  });

  it("expands a ~/ key against the home directory and joins a relative dir to the companions", () => {
    const { home, project } = makeHome();
    writeRegistry(home, { projects: { "~/projects/app": { dir: "team/app" } } });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.companion).toEqual({
      dir: join(home, ".alignfirst", "companions", "team", "app"),
      exists: false,
      key: "~/projects/app",
      defaultLocation: "auto",
      items: {
        alignfirst: "auto",
        ".alignfirst-instructions": "auto",
        assistantInstructionsFile: "auto",
        workspaceRuntime: "auto",
        docs: "auto",
        ".plans": "auto",
        _sessions: "auto",
      },
    });
  });

  it("matches the main worktree from a linked worktree", () => {
    const { home, project } = makeHome();
    const linked = join(home, "worktrees", "app-feature");
    git(project, "worktree", "add", "--quiet", "-b", "feature", linked);
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "projects_app",
          items: { docs: "companion", ".plans": "project" },
          assistant: { profile: "work" },
        },
      },
    });
    const layout = resolveProjectLayout(linked, layoutContextOf(home));
    expect(layout.assistant).toEqual({ profile: "work" });
    expect(layout.companion?.dir).toBe(join(home, ".alignfirst", "companions", "projects_app"));
    expect(layout.locations.docs.path).toBe(
      join(home, ".alignfirst", "companions", "projects_app", "docs"),
    );
    expect(layout.locations[".plans"].path).toBe(join(linked, ".plans"));
  });

  it("matches the project's own key only, never an ancestor", () => {
    const { home, project } = makeHome();
    const ancestor = { dir: "projects", items: { docs: "companion" } };
    writeRegistry(home, { projects: { "~/projects": ancestor } });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion).toBeNull();
    writeRegistry(home, {
      projects: {
        "~/projects": ancestor,
        [project]: { dir: "app", items: { ".plans": "project" } },
      },
    });
    const companion = resolveProjectLayout(project, layoutContextOf(home)).companion;
    expect(companion?.key).toBe(project);
    expect(companion?.items).toMatchObject({ docs: "auto", ".plans": "project" });
  });

  it("matches a key through its real path and ignores a sibling prefix", () => {
    const { root, home, project } = makeHome();
    symlinkSync(join(home, "projects"), join(root, "linked-projects"));
    writeRegistry(home, { projects: { "~/projects/ap": { dir: "ap" } } });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion).toBeNull();
    const key = join(root, "linked-projects", "app");
    writeRegistry(home, { projects: { [key]: { dir: "app" } } });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion?.key).toBe(key);
  });

  it("resolves a ~/ dir against the real home directory", () => {
    const { root, home, project } = makeHome();
    const linkedHome = join(root, "linked-home");
    symlinkSync(home, linkedHome);
    writeRegistry(home, { projects: { "~/projects/app": { dir: "~/companions/app" } } });
    expect(resolveProjectLayout(project, layoutContextOf(linkedHome)).companion?.dir).toBe(
      join(home, "companions", "app"),
    );
  });

  it("uses an absolute dir as written, and its real path when it exists", () => {
    const { root, home, project } = makeHome();
    const target = join(root, "srv", "app-companion");
    writeRegistry(home, { projects: { "~/projects/app": { dir: join(root, "link") } } });
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion?.dir).toBe(
      join(root, "link"),
    );
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(root, "link"));
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion).toMatchObject({
      dir: target,
      exists: true,
    });
  });

  it("follows a symlinked companions directory, registry included", () => {
    const { root, home, project } = makeHome();
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(home, ".alignfirst"));
    symlinkSync(elsewhere, join(home, ".alignfirst", "companions"));
    writeRegistry(home, { projects: { "~/projects/app": { dir: "projects_app" } } });
    expect(existsSync(join(elsewhere, "registry.json"))).toBe(true);
    expect(resolveProjectLayout(project, layoutContextOf(home)).companion?.dir).toBe(
      join(elsewhere, "projects_app"),
    );
  });

  it("applies the resolution table", () => {
    const { home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "projects_app");
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "projects_app",
          items: {
            alignfirst: "companion",
            ".alignfirst-instructions": "project",
            assistantInstructionsFile: "auto",
          },
        },
      },
    });
    mkdirSync(companion, { recursive: true });
    mkdirSync(join(companion, ".alignfirst-instructions"));
    writeFileSync(
      join(companion, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, assistantInstructionsFile: "DEVELOPERS.md" }),
    );
    writeFileSync(join(companion, "DEVELOPERS.md"), "companion\n");
    writeFileSync(join(project, "DEVELOPERS.md"), "project\n");
    mkdirSync(join(project, "docs"));
    const { locations } = resolveProjectLayout(project, layoutContextOf(home));
    expect(locations.alignfirst).toEqual({
      path: join(companion, "alignfirst.json"),
      in: "companion",
      exists: true,
    });
    expect(locations[".alignfirst-instructions"]).toEqual({
      path: join(project, ".alignfirst-instructions"),
      in: "project",
      exists: false,
    });
    expect(locations.assistantInstructionsFile).toEqual({
      path: join(companion, "DEVELOPERS.md"),
      in: "companion",
      exists: true,
    });
    expect(locations.docs).toEqual({ path: join(project, "docs"), in: "project", exists: true });
    expect(locations[".plans"]).toEqual({
      path: join(companion, ".plans"),
      in: "companion",
      exists: false,
    });
  });

  it("resolves _sessions to the companion only when set to companion", () => {
    const { home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "projects_app");
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "projects_app",
          items: { ".plans": "project", _sessions: "companion" },
        },
      },
    });
    const separate = resolveProjectLayout(project, layoutContextOf(home)).locations;
    expect(separate[".plans"].path).toBe(join(project, ".plans"));
    expect(separate._sessions).toEqual({
      path: join(companion, ".plans"),
      in: "companion",
      exists: false,
    });

    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", items: { _sessions: "auto" } } },
    });
    const shared = resolveProjectLayout(project, layoutContextOf(home)).locations;
    expect(shared._sessions).toEqual(shared[".plans"]);
  });

  it("rejects _sessions on companion with an automatic .plans", () => {
    const { home, project } = makeHome();
    writeRegistry(home, {
      projects: { "~/projects/app": { dir: "projects_app", items: { _sessions: "companion" } } },
    });
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
  });

  it("applies registration defaults before explicit auto/project exceptions and session safety", () => {
    const { home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "app");
    mkdirSync(join(project, "docs"));
    mkdirSync(join(project, ".plans"));
    writeFileSync(join(project, "alignfirst.json"), JSON.stringify({ schemaVersion: 1 }));
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          defaultLocation: "companion",
          items: { alignfirst: "auto", docs: "project", ".plans": "project" },
        },
      },
    });
    const layout = resolveProjectLayout(project, layoutContextOf(home));
    expect(layout.locations.alignfirst.in).toBe("project");
    expect(layout.locations.docs.in).toBe("project");
    expect(layout.locations._sessions.path).toBe(join(companion, ".plans"));
    expect(layout.locations.workspaceRuntime.in).toBe("companion");
    expect(layout.selectionOrigins).toMatchObject({
      alignfirst: "item",
      docs: "item",
      _sessions: "defaultLocation",
      workspaceRuntime: "defaultLocation",
    });
    expect(existsSync(companion)).toBe(false);
    writeRegistry(home, {
      projects: {
        "~/projects/app": { dir: "app", defaultLocation: "companion", items: { ".plans": "auto" } },
      },
    });
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          defaultLocation: "companion",
          items: {
            alignfirst: "auto",
            ".plans": "project",
            _sessions: "auto",
            workspaceRuntime: "auto",
          },
        },
      },
    });
    const automatic = resolveProjectLayout(project, layoutContextOf(home));
    expect(automatic.locations._sessions).toEqual(automatic.locations[".plans"]);
    expect(automatic.locations.workspaceRuntime.path).toBe(join(project, ".data"));
    expect(automatic.locations.workspaceRuntime.in).toBe("project");
    expect(automatic.selectionOrigins.workspaceRuntime).toBe("item");
    mkdirSync(join(companion, ".data"), { recursive: true });
    expect(resolveProjectLayout(project, layoutContextOf(home)).locations.workspaceRuntime.in).toBe(
      "project",
    );
    expect(automatic.locations.assistantInstructionsFile).toEqual({
      path: join(companion, "ASSISTANTS.md"),
      in: "companion",
      exists: false,
    });
    writeRegistry(home, {
      projects: {
        "~/projects/app": { defaultLocation: "companion", assistant: { profile: "work" } },
      },
    });
    expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow();
  });

  it("defaults instructions to ASSISTANTS.md and rejects lexical escapes from the selected root", () => {
    const { root, home, project } = makeHome();
    const companion = join(home, ".alignfirst", "companions", "app");
    mkdirSync(companion, { recursive: true });
    const config = join(project, "alignfirst.json");
    const set = (assistantInstructionsFile: string) =>
      writeFileSync(config, JSON.stringify({ schemaVersion: 1, assistantInstructionsFile }));
    writeFileSync(join(project, "DEVELOPERS.md"), "not discovered");
    expect(
      resolveProjectLayout(project, layoutContextOf(home)).locations.assistantInstructionsFile,
    ).toEqual({
      path: join(project, "ASSISTANTS.md"),
      in: "project",
      exists: false,
    });
    set("guides/development.md");
    expect(
      resolveProjectLayout(project, layoutContextOf(home)).locations.assistantInstructionsFile,
    ).toEqual({
      path: join(project, "guides/development.md"),
      in: "project",
      exists: false,
    });
    for (const path of ["../outside.md", join(root, "absolute.md"), "  "]) {
      set(path);
      expect(() => resolveProjectLayout(project, layoutContextOf(home))).toThrow(
        "assistantInstructionsFile",
      );
    }
    set("escape/guide.md");
    writeRegistry(home, {
      projects: {
        "~/projects/app": {
          dir: "app",
          items: { alignfirst: "project", assistantInstructionsFile: "companion" },
        },
      },
    });
    expect(
      resolveProjectLayout(project, layoutContextOf(home)).locations.assistantInstructionsFile,
    ).toEqual({
      path: join(companion, "escape/guide.md"),
      in: "companion",
      exists: false,
    });
  });

  it("gives no companion to a bare repository or a directory outside git", () => {
    const { root, home } = makeHome();
    const bare = join(home, "projects", "bare.git");
    git(root, "init", "--quiet", "--bare", bare);
    const plain = join(home, "projects", "plain");
    mkdirSync(plain);
    writeRegistry(home, {
      projects: { "~/projects/bare.git": { dir: "bare" }, "~/projects/plain": { dir: "plain" } },
    });
    expect(resolveProjectLayout(bare, layoutContextOf(home)).companion).toBeNull();
    expect(resolveProjectLayout(plain, layoutContextOf(home)).companion).toBeNull();
  });
});

interface HomeFixture {
  root: string;
  home: string;
  project: string;
}

function makeHome(owner = dirs): HomeFixture {
  const root = makeTempDir("alignfirst-layout-");
  owner.push(root);
  configureGit(root);
  const home = join(root, "home");
  const project = join(home, "projects", "app");
  initRepository(project);
  return { root, home, project };
}
