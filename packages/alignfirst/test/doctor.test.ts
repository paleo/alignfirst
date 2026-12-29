import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/cli.js";
import type { CodingProfile } from "../src/code/code-settings.js";
import type { CommandContext } from "../src/context.js";
import {
  nestedCompanionDirs,
  sharedCompanionDirs,
  strayRegistryKeys,
} from "../src/project-layout.js";
import { findInstalledSkill, resolveSkillRoots } from "../src/skills.js";
import { shippedSkillVersion } from "../src/skills/shipped.js";
import {
  configureGit,
  initRepository,
  layoutContextOf,
  makeCompanionProject,
  makeSink,
  makeTempDir,
  runMain,
  writeInstall,
  writeRegistry,
  writeSettings,
} from "./helpers.js";

const dirs: string[] = [];
const DEFAULT_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("doctor command", () => {
  it("renders the external Skills update through the launching runner", async () => {
    const home = temp();
    installSkill(join(home, ".agents", "skills"), "alignfirst", "3.0.0");
    const stdout = makeSink();
    const env = { npm_config_user_agent: "bun/1", npm_command: "exec", PATH: "" };
    expect(
      await main({
        argv: ["runtime", "alignfirst", "doctor"],
        cwd: home,
        home,
        env,
        evidence: { runtime: "bun", env, cwd: home, executable: "/runtime" },
        stdout,
        stderr: makeSink(),
      }),
    ).toBe(0);
    expect(stdout.text()).toContain("bunx --bun skills update --global --yes");
  });

  it("reports a profile without a companion and warns about unmatched profile keys", async () => {
    const { root, home, project } = makeCompanionProject({});
    dirs.push(root);
    writeRegistry(home, {
      projects: {
        "~/app": { assistant: { profile: "unprovisioned" } },
        "~/gone": { assistant: { profile: "work" } },
      },
    });
    const result = await runMain(["doctor"], { cwd: project, home });
    expect(result.stdout).toContain("unprovisioned");
    expect(result.stdout).toContain("~/gone");
  });

  it("reports selected companion and project paths", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      docs: "companion",
      ".plans": "project",
    });
    dirs.push(root);
    mkdirSync(join(project, ".plans"));
    const result = await runMain(["doctor"], { cwd: project, env: { PATH: "" }, home });
    expect(result.code).toBe(0);
    for (const path of [
      join(companion, "alignfirst.json"),
      join(companion, ".alignfirst-instructions"),
      join(companion, "docs"),
      join(project, ".data"),
      join(project, ".plans"),
    ])
      expect(result.stdout).toContain(path);
  });

  it.each([
    { clone: "a legacy clone", entry: ".local-wt/workspace-registry" },
    { clone: "a leftover .local-wt", entry: ".local-wt/logs" },
  ])("warns about $clone with the upgrade command", async ({ entry }) => {
    const cwd = tempRepository();
    mkdirSync(join(cwd, entry), { recursive: true });
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(lineOf(result.stdout, "upgrade-data-dir")).toMatch(/^\[warn\] Workspace: /);
  });

  it("reports the number of pending feedback entries, when there is one", async () => {
    const home = temp();
    const entry = ["--about", "machine", "--title", "Odd", "-m", "Details."];
    const add = ["feedback", "add", "--project", home, ...entry];
    expect((await runMain(add, { cwd: home, home })).code).toBe(0);
    const pending = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(lineOf(pending.stdout, "] Feedback:")).toMatch(/^\[ok\] Feedback: 1\b/);

    expect((await runMain(["feedback", "dismiss", "1"], { cwd: home, home })).code).toBe(0);
    const none = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(lineOf(none.stdout, "] Feedback:")).toBeUndefined();
  });

  it("accepts a missing assistant guide in a companion placement", async () => {
    const { root, home, project, companion } = makeCompanionProject({
      assistantInstructionsFile: "companion",
      docs: "companion",
    });
    dirs.push(root);
    const result = await runMain(["doctor"], { cwd: project, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, join(companion, "ASSISTANTS.md"))).toBe("ok");
    expect(levelOf(result.stdout, join(companion, "docs"))).toBe("warn");
  });

  it("continues after an invalid project config", async () => {
    const cwd = tempRepository();
    writeFileSync(join(cwd, "alignfirst.json"), "{");
    installSkill(join(cwd, ".agents", "skills"), "alignfirst", "4.2.3");
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(join(cwd, "alignfirst.json"));
    expect(result.stdout).toContain("4.2.3");
  });

  it("reports a project pin that differs from the running version as an error", async () => {
    const cwd = temp();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cliVersion: "0.0.1-pinned" }),
    );
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.code).toBe(0);
    expect(levelOf(result.stdout, "0.0.1-pinned")).toBe("error");
  });

  it("reports the configured default branch and installed skill version", async () => {
    const cwd = tempRepository();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({
        schemaVersion: 1,
        conventions: { git: { defaultBranch: "release/integration" } },
      }),
    );
    installSkill(join(cwd, ".agents", "skills"), "alignfirst", "3.12.0");
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.stdout).toContain("release/integration");
    expect(result.stdout).toContain("3.12.0");
  });

  it("skips the project checks outside a Git repository", async () => {
    const cwd = temp();
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    const project = lines.indexOf("# Project");
    expect(lines[0]).toBe("# Machine");
    expect(lines.slice(1, project)).toContainEqual(expect.stringMatching(/^\[\w+\] CLI: /));
    expect(lines.slice(project + 1)).toEqual([expect.stringMatching(/^\[info\] Git: /)]);
  });

  it("keeps the project checks inside a Git repository", async () => {
    const cwd = tempRepository();
    const result = await runMain(["doctor"], { cwd, env: { PATH: "" }, home: cwd });
    expect(levelOf(result.stdout, "] Work files: ")).toBe("error");
  });

  it("asks for the install only when a runner-free skill is installed without it", async () => {
    const home = temp();
    const root = join(home, ".agents", "skills");
    const installHint = "npx -y alignfirst install";
    installSkill(root, "alspec", "5.0.0", "Run `npx -y alignfirst guide spec`.\n");
    const runnerSkill = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(runnerSkill.stdout).not.toContain(installHint);

    installSkill(root, "alplan", "5.0.0", "Run `alignfirst guide plan`.\n");
    const withoutInstall = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(withoutInstall.stdout, installHint)).toBe("warn");

    const store = join(home, ".alignfirst", "install");
    mkdirSync(join(store, "bin"), { recursive: true });
    writeFileSync(join(store, "bin", "alignfirst"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(store, "current-version"), "5.0.0\n");
    writeFileSync(
      join(store, "install.json"),
      JSON.stringify({ schemaVersion: 1, runtime: { kind: "node", path: process.execPath } }),
    );
    const installed = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(installed.stdout).not.toContain(installHint);
  });

  it("reports an install missing from PATH, with the line for the shell profile", async () => {
    const home = temp();
    const store = join(home, ".alignfirst", "install");
    const localBin = join(home, ".local", "bin");
    mkdirSync(join(store, "bin"), { recursive: true });
    writeFileSync(join(store, "current-version"), "5.0.0\n");
    writeFileSync(join(store, "bin", "alignfirst"), "#!/bin/sh\n", { mode: 0o755 });
    const pathEntry = join(localBin, "alignfirst");
    writeFileSync(
      join(store, "install.json"),
      JSON.stringify({
        schemaVersion: 1,
        runtime: { kind: "node", path: process.execPath },
        pathEntry,
      }),
    );
    mkdirSync(localBin, { recursive: true });
    symlinkSync(join(store, "bin", "alignfirst"), pathEntry);
    const line = 'export PATH="$HOME/.local/bin:$PATH"';
    const env = { SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" };

    const missing = await runMain(["doctor"], { cwd: home, env, home });
    expect(levelOf(missing.stdout, line)).toBe("error");
    expect(lineOf(missing.stdout, line)).toContain(join(home, ".zshrc"));

    const onPath = { ...env, PATH: `${localBin}:/usr/bin:/bin` };
    const found = await runMain(["doctor"], { cwd: home, env: onPath, home });
    expect(found.stdout).not.toContain(line);

    // A profile edit cannot bring back a deleted link.
    rmSync(pathEntry);
    const unlinked = await runMain(["doctor"], { cwd: home, env: onPath, home });
    expect(unlinked.stdout).not.toContain(line);
    expect(levelOf(unlinked.stdout, "alignfirst install")).toBe("error");

    // A competing alignfirst on PATH does not hide the broken link.
    const otherBin = join(home, "other-bin");
    mkdirSync(otherBin);
    writeFileSync(join(otherBin, "alignfirst"), "#!/bin/sh\n", { mode: 0o755 });
    const shadowed = { ...onPath, PATH: `${otherBin}:${onPath.PATH}` };
    const competing = await runMain(["doctor"], { cwd: home, env: shadowed, home });
    expect(levelOf(competing.stdout, "alignfirst install")).toBe("error");
  });

  // `install` rejects a foreign ~/.local/bin/alignfirst when no other entry is free.
  it("names the file that blocks the install", async () => {
    const home = temp();
    const store = join(home, ".alignfirst", "install");
    const blocking = join(home, ".local", "bin", "alignfirst");
    mkdirSync(join(store, "bin"), { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(store, "current-version"), "5.0.0\n");
    writeFileSync(join(store, "bin", "alignfirst"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(blocking, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(
      join(store, "install.json"),
      JSON.stringify({
        schemaVersion: 1,
        runtime: { kind: "node", path: process.execPath },
        pathEntry: join(home, "bin", "alignfirst"),
      }),
    );
    const env = { SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" };
    const result = await runMain(["doctor"], { cwd: home, env, home });
    expect(levelOf(result.stdout, blocking)).toBe("error");
  });

  it("judges alassistant against its own shipped version", async () => {
    const home = temp();
    const version = shippedSkillVersion("alassistant");
    if (version === undefined) throw new Error("the shipped alassistant has no version");
    installSkill(join(home, ".agents", "skills"), "alassistant", version);
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "Skills: alassistant")).toBe("ok");
  });
});

describe("doctor managed skills", () => {
  it("warns about a skill that differs from the shipped text", async () => {
    const home = await homeWithManagedSkills();
    writeFileSync(join(home, ".agents", "skills", "alspec", "SKILL.md"), "edited\n");
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "Skills: alspec")).toBe("warn");
    expect(lineOf(result.stdout, "Skills: alspec")).toContain("skills update");
    expect(levelOf(result.stdout, "Skills: alplan")).toBe("ok");
  });

  it("warns about a Claude directory that lacks a link", async () => {
    const home = await homeWithManagedSkills();
    const claude = join(home, ".claude");
    const ok = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(ok.stdout, `Skills: ${claude}`)).toBe("ok");

    rmSync(join(claude, "skills", "alplan"));
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, `Skills: ${claude}`)).toBe("warn");
  });

  it("asks for the install when no command skill is installed", async () => {
    const home = temp();
    writeInstall(home);
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "no command skill")).toBe("warn");
    expect(lineOf(result.stdout, "no command skill")).toContain("skills install");
  });

  it("accepts alassistant alone", async () => {
    const home = temp();
    writeInstall(home);
    await installManagedSkill(home, "alassistant");
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "Skills: alassistant")).toBe("ok");
    const warnings = result.stdout.split("\n").filter((line) => /^\[warn\] Skills: /.test(line));
    expect(warnings).toEqual([]);
  });

  it("reports alassistant missing beside a protocol command", async () => {
    const home = temp();
    writeInstall(home);
    await installManagedSkill(home, "alspec");
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(levelOf(result.stdout, "Skills: alassistant")).toBe("warn");
  });

  it.each([
    {
      state: "a warning when the npx skills lock tracks a managed skill",
      setUp: (home: string) => {
        mkdirSync(join(home, ".agents"), { recursive: true });
        writeFileSync(
          join(home, ".agents", ".skill-lock.json"),
          JSON.stringify({ version: 3, skills: { alspec: { source: "paleo/alignfirst" } } }),
        );
      },
      level: "warn",
      adviseExternalUpdate: false,
    },
    {
      state: "an info when manageSkills is false",
      setUp: (home: string) => writeSettings(home, { manageSkills: false }),
      level: "info",
      adviseExternalUpdate: true,
    },
  ])(
    "reports the management state first: $state",
    async ({ setUp, level, adviseExternalUpdate }) => {
      const home = temp();
      writeInstall(home);
      installSkill(join(home, ".agents", "skills"), "alspec", "4.0.1");
      setUp(home);
      const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
      expect(levelOf(result.stdout, "] Skills: ")).toBe(level);
      expect(levelOf(result.stdout, "alspec 4.0.1")).toBe("warn");
      expect(result.stdout.includes("npx -y skills update --global --yes")).toBe(
        adviseExternalUpdate,
      );
    },
  );
});

/** A CLI install with the command skills, linked into `~/.claude`. */
async function homeWithManagedSkills(): Promise<string> {
  const home = temp();
  writeInstall(home);
  mkdirSync(join(home, ".claude"));
  const install = await runMain(["skills", "install"], { cwd: home, env: {}, home });
  expect(install.code, install.stderr).toBe(0);
  return home;
}

async function installManagedSkill(home: string, name: string): Promise<void> {
  const args = ["skills", "install", "--skill", name];
  const install = await runMain(args, { cwd: home, env: {}, home });
  expect(install.code, install.stderr).toBe(0);
}

describe("doctor legacy names", () => {
  it.each<LegacyCase>([
    {
      leftover: "aligndev.settings.json in use",
      setUp: (home) => writeHomeFile(home, "aligndev.settings.json", "{}"),
    },
    {
      leftover: "aligndev.settings.json ignored beside the code of settings.json",
      setUp: (home) => {
        writeHomeFile(home, "aligndev.settings.json", "{}");
        writeHomeFile(home, "settings.json", JSON.stringify({ code: {} }));
      },
    },
    {
      leftover: "aligndev.store.sqlite",
      setUp: (home) => writeHomeFile(home, "aligndev.store.sqlite", ""),
    },
    {
      leftover: "the registry key aligndev",
      setUp: (home) =>
        writeRegistry(home, { projects: { "~/other": { aligndev: { profile: "work" } } } }),
    },
    {
      leftover: "the registry key items._aligndev",
      setUp: (home) =>
        writeRegistry(home, {
          projects: { "~/other": { dir: "other", items: { _aligndev: "companion" } } },
        }),
    },
    {
      leftover: "ALIGNDEV_ASSISTANT_HARNESS",
      setUp: () => {},
      env: { ALIGNDEV_ASSISTANT_HARNESS: "claude" },
    },
    {
      leftover: "the aligndev skill",
      setUp: (home) => installSkill(join(home, ".agents", "skills"), "aligndev", "1.0.1"),
    },
    {
      leftover: "an _aligndev directory in the work files",
      setUp: (home) => {
        mkdirSync(join(home, ".plans", "_aligndev"), { recursive: true });
      },
    },
  ])("warns about $leftover in the last machine section", async ({ setUp, env: leftoverEnv }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = temp();
    setUp(home);
    const env = { PATH: "", ...leftoverEnv };
    const result = await runMain(["doctor"], { cwd: home, env, home });
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    const legacy = lines.filter((line) => line.includes("] Legacy names: "));
    expect(legacy).toHaveLength(1);
    expect(legacy[0]).toMatch(/^\[warn\] .*; upgrade guide: alignfirst setup guide upgrade$/);
    const project = lines.indexOf("# Project");
    expect(lines[0]).toBe("# Machine");
    expect(project).toBeGreaterThan(0);
    const machine = lines.slice(0, project).filter((line) => line !== "");
    expect(machine.at(-1)).toBe(legacy[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("counts the _aligndev directories of the live tickets only", async () => {
    const home = temp();
    for (const dir of ["_aligndev", "42/_aligndev", "_archives/7/_aligndev"])
      mkdirSync(join(home, ".plans", dir), { recursive: true });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: "" }, home });
    expect(lineOf(result.stdout, "Legacy names: ")).toMatch(/: 2 _aligndev /);
  });

  it("prints no legacy line once every name is the new one", async () => {
    const home = temp();
    writeHomeFile(home, "settings.json", JSON.stringify({ code: {} }));
    writeHomeFile(home, "assistant.store.sqlite", "");
    writeRegistry(home, {
      projects: {
        "~/other": {
          dir: "other",
          assistant: { profile: "work" },
          items: { _sessions: "companion" },
        },
      },
    });
    installSkill(join(home, ".agents", "skills"), "alassistant", "1.0.1");
    mkdirSync(join(home, ".plans", "42", "_sessions"), { recursive: true });
    const env = { PATH: "", ALIGNFIRST_ASSISTANT_HARNESS: "claude" };
    const result = await runMain(["doctor"], { cwd: home, env, home });
    expect(result.stdout).not.toContain("Legacy names");
  });
});

describe("doctor Pi extension", () => {
  it("checks @alignfirst/pi-jobs once per environment of the enabled pi profiles", async () => {
    const home = temp();
    const piDir = join(home, "pi-default");
    const bare = join(home, "bare-pi");
    writePiListing(piDir, [{ source: "npm:@alignfirst/pi-jobs", name: "@alignfirst/pi-jobs" }]);
    writePiListing(bare, []);
    writeSettings(home, {
      code: {
        profiles: {
          "pi-main": { harness: "pi" },
          "pi-agent": { harness: "pi" },
          "pi-bare": { harness: "pi", configDir: bare },
          "pi-off": { harness: "pi", configDir: bare, disabled: true },
          claude: { harness: "claude" },
        },
      },
    });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: fakePi(piDir) }, home });
    expect(result.code).toBe(0);
    expect(lineOf(result.stdout, "] Pi:")).toBe(
      "[ok] Pi: @alignfirst/pi-jobs installed (profiles pi-main, pi-agent)",
    );
    expect(lineOf(result.stdout, "pi-bare")).toBe(
      "[warn] Pi: @alignfirst/pi-jobs missing (profile pi-bare); " +
        `install it: PI_CODING_AGENT_DIR=${bare} pi install npm:@alignfirst/pi-jobs`,
    );
    expect(result.stdout).not.toContain("pi-off");
  });

  it.each<[string, PiListingEntry[], Section?]>([
    ["a configured source with no installed path", [{ source: "npm:@alignfirst/pi-jobs" }]],
    ["a package of another scope", [{ source: "npm:@example/pi-jobs", name: "@example/pi-jobs" }]],
    [
      "a project package",
      [{ source: "npm:@alignfirst/pi-jobs", name: "@alignfirst/pi-jobs" }],
      "Project packages:",
    ],
  ])("reports @alignfirst/pi-jobs missing with %s", async (_label, entries, section) => {
    const home = temp();
    const piDir = join(home, "pi-default");
    writePiListing(piDir, entries, section);
    writeSettings(home, { code: { profiles: { "pi-main": { harness: "pi" } } } });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: fakePi(piDir) }, home });
    expect(lineOf(result.stdout, "] Pi:")).toBe(
      "[warn] Pi: @alignfirst/pi-jobs missing (profile pi-main); " +
        "install it: pi install npm:@alignfirst/pi-jobs",
    );
  });

  // The listing of `piDir` is empty: every profile misses the package.
  it.each<[string, (piDir: string) => CodingProfile, NodeJS.ProcessEnv, string]>([
    [
      "removes an inherited directory that the profile resets",
      () => ({ harness: "pi", configDir: null }),
      { PI_CODING_AGENT_DIR: "/inherited-pi" },
      "install it: env -u PI_CODING_AGENT_DIR pi install npm:@alignfirst/pi-jobs",
    ],
    [
      "names a directory set in the profile env without its value",
      (piDir) => ({ harness: "pi", env: { PI_CODING_AGENT_DIR: piDir } }),
      {},
      "install it with PI_CODING_AGENT_DIR set as in the profile's env: " +
        "pi install npm:@alignfirst/pi-jobs",
    ],
    [
      "names a HOME set in the profile env without its value",
      () => ({ harness: "pi", env: { HOME: "/profile-home" } }),
      {},
      "install it with HOME set as in the profile's env: pi install npm:@alignfirst/pi-jobs",
    ],
  ])("the install hint %s", async (_label, profileOf, callerEnv, hint) => {
    const home = temp();
    const piDir = join(home, "pi-default");
    writePiListing(piDir, []);
    writeSettings(home, { code: { profiles: { "pi-main": profileOf(piDir) } } });
    const env = { ...callerEnv, PATH: fakePi(piDir) };
    const result = await runMain(["doctor"], { cwd: home, env, home });
    expect(lineOf(result.stdout, "] Pi:")).toBe(
      `[warn] Pi: @alignfirst/pi-jobs missing (profile pi-main); ${hint}`,
    );
  });

  it("accepts @alignfirst/pi-jobs installed from a local path", async () => {
    const home = temp();
    const piDir = join(home, "pi-default");
    writePiListing(piDir, [{ source: "../pi-jobs", name: "@alignfirst/pi-jobs" }]);
    writeSettings(home, { code: { profiles: { "pi-main": { harness: "pi" } } } });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: fakePi(piDir) }, home });
    expect(lineOf(result.stdout, "] Pi:")).toBe(
      "[ok] Pi: @alignfirst/pi-jobs installed (profile pi-main)",
    );
  });

  it("checks apart the profiles of one Pi directory whose environments differ", async () => {
    const home = temp();
    const piDir = join(home, "pi-default");
    writePiListing(piDir, [{ source: "npm:@alignfirst/pi-jobs", name: "@alignfirst/pi-jobs" }]);
    writeSettings(home, {
      code: {
        profiles: {
          "pi-main": { harness: "pi" },
          "pi-nopath": { harness: "pi", env: { PATH: temp() } },
        },
      },
    });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: fakePi(piDir) }, home });
    expect(lineOf(result.stdout, "pi-main")).toBe(
      "[ok] Pi: @alignfirst/pi-jobs installed (profile pi-main)",
    );
    expect(lineOf(result.stdout, "pi-nopath")).toMatch(
      /^\[warn\] Pi: `pi list` not found \(profile pi-nopath\)/u,
    );
  });

  it("warns when a pi profile finds no pi executable", async () => {
    const home = temp();
    writeSettings(home, { code: { profiles: { "pi-main": { harness: "pi" } } } });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: temp() }, home });
    expect(lineOf(result.stdout, "] Pi:")).toMatch(
      /^\[warn\] Pi: `pi list` not found \(profile pi-main\)/u,
    );
  });

  it("prints no Pi line without an enabled pi profile", async () => {
    const home = temp();
    writeSettings(home, { code: { profiles: { claude: { harness: "claude" } } } });
    const result = await runMain(["doctor"], { cwd: home, env: { PATH: fakePi(temp()) }, home });
    expect(result.stdout).not.toContain("] Pi:");
  });
});

type Section = "User packages:" | "Project packages:";

interface PiListingEntry {
  source: string;
  // The package installed at the source's path; absent when it is not installed.
  name?: string;
}

/**
 * A directory with a `pi` whose `list --no-approve` prints the listing of its Pi directory:
 * `PI_CODING_AGENT_DIR`, or `defaultDir` when unset.
 */
function fakePi(defaultDir: string): string {
  const bin = temp();
  const script = [
    "#!/bin/sh",
    '[ "$1 $2" = "list --no-approve" ] || exit 2',
    // Shell builtins only: the PATH of a test may hold nothing else.
    `while IFS= read -r line; do echo "$line"; done < "\${PI_CODING_AGENT_DIR:-${defaultDir}}/listing.txt"`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "pi"), script, { mode: 0o755 });
  return bin;
}

/** Writes the `pi list` output of a Pi directory, with a `package.json` per installed entry. */
function writePiListing(
  piDir: string,
  entries: PiListingEntry[],
  section: Section = "User packages:",
): void {
  const lines = entries.length === 0 ? ["No packages installed."] : [section];
  for (const { source, name } of entries) {
    lines.push(`  ${source}`);
    if (name === undefined) continue;
    const path = join(piDir, "npm", "node_modules", name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.json"), JSON.stringify({ name }));
    lines.push(`    ${path}`);
  }
  mkdirSync(piDir, { recursive: true });
  writeFileSync(join(piDir, "listing.txt"), `${lines.join("\n")}\n`);
}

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
    const roots = resolveSkillRoots(makeContext(home, cwd, { PI_CODING_AGENT_DIR: value }));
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
    const roots = resolveSkillRoots(makeContext(home, home, { PI_CODING_AGENT_DIR: custom }));
    expect(roots).toEqual([
      ...DEFAULT_ROOTS.map((root) => join(home, root)),
      join(custom, "skills"),
    ]);
    expect(findInstalledSkill(roots, "al")).toEqual({
      root: join(home, ".claude", "skills"),
      version: "4.0.1",
      runnerFree: true,
    });
    expect(findInstalledSkill(roots, "alplan")).toBeUndefined();
  });

  it("deduplicates canonical roots without changing precedence and tolerates missing roots", () => {
    const home = temp();
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    symlinkSync(join(home, ".agents", "skills"), join(home, ".pi", "agent", "skills"));
    expect(resolveSkillRoots(makeContext(home, home, {}))).toEqual(
      DEFAULT_ROOTS.map((root) => join(home, root)),
    );
  });
});

describe("registry warnings", () => {
  it("lists the keys that name no git main worktree", () => {
    const { root, home, project } = makeCompanionProject({});
    dirs.push(root);
    mkdirSync(join(project, "src"));
    writeRegistry(home, {
      projects: {
        "~": { dir: "home" },
        "~/app": { dir: "app" },
        "~/app/src": { dir: "app_src" },
        "~/gone": { dir: "gone" },
      },
    });
    expect(strayRegistryKeys(layoutContextOf(home)).sort()).toEqual(["~", "~/app/src", "~/gone"]);
  });

  it("groups the keys sharing a companion directory, whatever its spelling", () => {
    const home = temp();
    writeRegistry(home, {
      projects: {
        "~/app": { dir: "app" },
        "~/one": { dir: "shared" },
        "~/two": { dir: "~/.alignfirst/companions/shared" },
      },
    });
    expect(sharedCompanionDirs(layoutContextOf(home))).toEqual([
      { dir: join(companionsDir(home), "shared"), keys: ["~/one", "~/two"] },
    ]);
  });

  it("finds a companion directory inside another key's companion directory", () => {
    const home = temp();
    writeRegistry(home, {
      projects: { "~/app": { dir: "app" }, "~/one": { dir: "team" }, "~/two": { dir: "team/two" } },
    });
    const team = join(companionsDir(home), "team");
    expect(nestedCompanionDirs(layoutContextOf(home))).toEqual([
      { dir: join(team, "two"), keys: ["~/two"], outerDir: team, outerKeys: ["~/one"] },
    ]);
  });
});

interface LegacyCase {
  leftover: string;
  setUp: (home: string) => void;
  env?: Record<string, string>;
}

/** The level of the first doctor line mentioning `fragment`. */
function levelOf(stdout: string, fragment: string): string | undefined {
  const line = lineOf(stdout, fragment);
  return line === undefined ? undefined : /^\[(\w+)\]/u.exec(line)?.[1];
}

function lineOf(stdout: string, fragment: string): string | undefined {
  return stdout.split("\n").find((candidate) => candidate.includes(fragment));
}

function makeContext(home: string, cwd: string, env: NodeJS.ProcessEnv): CommandContext {
  return {
    ...layoutContextOf(home),
    cwd,
    env,
    form: "alignfirst",
    runnerForm: "npx -y alignfirst",
    version: "0.0.0",
    stdin: Readable.from([]),
    stdout: makeSink(),
    stderr: makeSink(),
  };
}

function companionsDir(home: string): string {
  return join(realpathSync(home), ".alignfirst", "companions");
}

function writeHomeFile(home: string, name: string, content: string): void {
  mkdirSync(join(home, ".alignfirst"), { recursive: true });
  writeFileSync(join(home, ".alignfirst", name), content);
}

function installSkill(root: string, name: string, version: string, body = ""): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nmetadata:\n  version: "${version}"\n---\n${body}`);
}

function temp(): string {
  const dir = makeTempDir("alignfirst-doctor-");
  dirs.push(dir);
  return dir;
}

function tempRepository(): string {
  const dir = temp();
  configureGit(dir);
  initRepository(dir);
  return dir;
}
