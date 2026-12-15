import {
  chmodSync,
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Input } from "../../src/context.js";
import { releaseBin, releaseCli, type Store, storeOf } from "../../src/install/store.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import { DEFAULT_SKILLS } from "../../src/skills.js";
import {
  makeTempDir,
  NPX_ENV,
  packageVersion,
  runMain,
  writeInstall,
  writeSettings,
} from "../helpers.js";

// The exit code of the stub release: a redirected call returns it.
const STUB_EXIT_CODE = 42;

let home: string;
let store: Store;

beforeEach(() => {
  home = makeTempDir("alignfirst-install-");
  store = storeOf(home);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("install", () => {
  it("fails on a dangling settings symlink before any change to the store", async () => {
    mkdirSync(join(home, ".alignfirst"));
    symlinkSync(join(home, "missing.json"), join(home, ".alignfirst", "settings.json"));
    const result = await runMain(["install", "--no-link"], { cwd: home, home, env: { PATH: "" } });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("settings.json");
    expect(existsSync(store.root)).toBe(false);
  });

  it("enables no runner redirection when the first install fails", async () => {
    writeStubRelease(packageVersion);
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", "alignfirst"), "");
    const install = await runMain(["install"], { cwd: home, home, env: { PATH: "" } });
    expect(install.code).toBe(1);
    expect(readSettings().preferInstalled).toBe(true);
    const call = await runMain(["conventions"], { cwd: home, home, env: { ...NPX_ENV, PATH: "" } });
    expect(call.code, call.stderr).toBe(0);
  });

  it.each([
    {
      label: "a plain bunx launch without --no-link",
      args: ["install"],
      env: { npm_config_user_agent: "bun/1.4.4 npm/? node/v26.3.0 linux x64", PATH: "" },
      expectedHint: "To run it on Bun: bunx --bun alignfirst install",
    },
    {
      label: "a plain bunx launch with --no-link",
      args: ["install", "--no-link"],
      env: { npm_config_user_agent: "bun/1.4.4 npm/? node/v26.3.0 linux x64", PATH: "" },
      expectedHint: "To run it on Bun: bunx --bun alignfirst install --no-link",
    },
    {
      label: "an npx launch",
      args: ["install", "--no-link"],
      env: { ...NPX_ENV, PATH: "" },
      expectedHint: undefined,
    },
  ])("prints the recorded runtime for $label", async ({ args, env, expectedHint }) => {
    writeStubRelease(packageVersion);
    const result = await runMain(args, { cwd: home, home, env });
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.split("\n");
    const runtimeLine = lines.find((line) => line.startsWith("Runtime: "));
    expect(runtimeLine).toContain(realpathSync(process.execPath));
    const hintLine = lines.find((line) => line.startsWith("To run it on Bun:"));
    expect(hintLine).toBe(expectedHint);
  });
});

describe("install skills step", () => {
  it("installs the default set and no optional skill with --with-skills", async () => {
    writeStubRelease(packageVersion);
    const result = await install(["--no-link", "--with-skills"]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual([...DEFAULT_SKILLS].sort());
  });

  it("adds no skill and leaves an installed one unchanged without --with-skills", async () => {
    writeStubRelease(packageVersion);
    const skill = join(home, ".agents", "skills", "alspec");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "outdated\n");
    const result = await install(["--no-link"]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["alspec"]);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("outdated\n");
  });

  it("leaves the skills and the npx skills lock alone when the lock tracks a managed skill", async () => {
    writeStubRelease(packageVersion);
    const lock = join(home, ".agents", ".skill-lock.json");
    mkdirSync(join(home, ".agents"), { recursive: true });
    writeFileSync(
      lock,
      JSON.stringify({ version: 3, skills: { alspec: { source: "paleo/alignfirst" } } }),
    );
    const before = readFileSync(lock, "utf8");
    const result = await install(["--no-link", "--with-skills"]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual([]);
    expect(readFileSync(lock, "utf8")).toBe(before);
  });
});

describe("an older release under a newer default release", () => {
  const newer = "99.0.0";

  it.each([
    { args: ["install", "--no-link"], code: 0 },
    { args: ["install", "--no-link", "--with-skills"], code: 0 },
    { args: ["skills", "install"], code: 1 },
    { args: ["skills", "update"], code: 0 },
  ])("leaves the skills of the default release alone on $args", async ({ args, code }) => {
    writeStubRelease(packageVersion);
    writeStubRelease(newer);
    writeInstall(home);
    writeFileSync(join(store.root, "current-version"), `${newer}\n`);
    const skill = join(home, ".agents", "skills", "alspec");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "newer\n");
    // A project pinned to the older release, added with `install <version>`.
    const project = join(home, "project");
    mkdirSync(project);
    writeFileSync(
      join(project, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cliVersion: packageVersion }),
    );

    const result = await runMain(args, { cwd: project, home, env: { PATH: "" } });
    expect(result.code, result.stderr).toBe(code);
    expect(installedSkills()).toEqual(["alspec"]);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("newer\n");
  });
});

describe("install at a terminal", () => {
  const env = { PATH: "", SHELL: "/bin/zsh" };
  const line = 'export PATH="$HOME/.local/bin:$PATH"';

  it("adds the PATH line to the shell profile once, by default", async () => {
    writeStubRelease(packageVersion);
    for (let run = 0; run < 2; ++run) {
      const result = await runMain(["install"], { cwd: home, home, env, stdin: terminal("\n") });
      expect(result.code, result.stderr).toBe(0);
    }
    const profile = readFileSync(join(home, ".zshrc"), "utf8");
    expect(profile.split("\n").filter((candidate) => candidate === line)).toHaveLength(1);
  });

  it("asks again after an unrecognized answer", async () => {
    writeStubRelease(packageVersion);
    const result = await runMain(["install"], {
      cwd: home,
      home,
      env,
      stdin: terminal("cancel\ny\n"),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain(line);
  });

  it("adds no second line when another install adds it during the question", async () => {
    writeStubRelease(packageVersion);
    const profile = join(home, ".zshrc");
    const answeredAfterConcurrentAdd = new Readable({
      read() {
        appendFileSync(profile, `${line}\n`);
        this.push("\n");
        this.push(null);
      },
    });
    const stdin = Object.assign(answeredAfterConcurrentAdd, { isTTY: true });
    const result = await runMain(["install"], { cwd: home, home, env, stdin });
    expect(result.code, result.stderr).toBe(0);
    const lines = readFileSync(profile, "utf8").split("\n");
    expect(lines.filter((candidate) => candidate === line)).toHaveLength(1);
  });

  it.each([
    { case: "declined", stdin: terminal("n\n") },
    { case: "after an unrecognized answer and no other", stdin: terminal("cancel\n") },
    { case: "without a terminal", stdin: Readable.from(["y\n"]) },
  ])("prints the PATH line and leaves the profile alone, $case", async ({ stdin }) => {
    writeStubRelease(packageVersion);
    const result = await runMain(["install"], { cwd: home, home, env, stdin });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(line);
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });
});

describe("uninstall", () => {
  it("changes the settings only under the store lock", async () => {
    writeSettings(home, { preferInstalled: true });
    mkdirSync(store.root, { recursive: true });
    const lock = acquirePidLock(store.lock);
    if (lock.kind !== "acquired") throw new Error("the store lock is busy");
    const uninstall = runMain(["uninstall"], { cwd: home, home, env: {} });
    // Longer than one poll of the lock.
    await sleep(300);
    expect(readSettings().preferInstalled).toBe(true);
    lock.release();
    expect((await uninstall).code).toBe(0);
    expect(readSettings().preferInstalled).toBeUndefined();
  });

  it("removes the managed skills and keeps a foreign one", async () => {
    writeStubRelease(packageVersion);
    expect((await install(["--no-link", "--with-skills"])).code).toBe(0);
    const foreign = join(home, ".agents", "skills", "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "foreign\n");
    const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["foreign"]);
  });

  it.runIf(process.getuid?.() !== 0)(
    "keeps the CLI when a link resists, so that a retry removes the skills",
    async () => {
      writeStubRelease(packageVersion);
      mkdirSync(join(home, ".claude"));
      expect((await install(["--no-link", "--with-skills"])).code).toBe(0);
      const claudeSkills = join(home, ".claude", "skills");
      chmodSync(claudeSkills, 0o555);
      try {
        expect((await runMain(["uninstall"], { cwd: home, home, env: {} })).code).toBe(1);
      } finally {
        chmodSync(claudeSkills, 0o755);
      }
      expect(existsSync(join(home, ".alignfirst", "install"))).toBe(true);
      expect(readSettings().preferInstalled).toBe(true);

      const retry = await runMain(["uninstall"], { cwd: home, home, env: {} });
      expect(retry.code, retry.stderr).toBe(0);
      expect(installedSkills()).toEqual([]);
      expect(readdirSync(claudeSkills)).toEqual([]);
      expect(readSettings().preferInstalled).toBeUndefined();
    },
  );

  it.runIf(process.getuid?.() !== 0).each([
    { access: "unwritable", mode: 0o555 },
    { access: "unsearchable", mode: 0o444 },
  ])(
    "keeps the CLI when an interrupted swap in an $access directory cannot be completed, so that a retry completes it",
    async ({ mode }) => {
      writeStubRelease(packageVersion);
      expect((await install(["--no-link", "--with-skills"])).code).toBe(0);
      const root = join(home, ".agents", "skills");
      const aside = join(root, ".alspec.previous");
      rmSync(join(root, "alspec"), { recursive: true });
      mkdirSync(aside);
      writeFileSync(join(aside, "SKILL.md"), "outdated\n");
      chmodSync(root, mode);
      try {
        expect((await runMain(["uninstall"], { cwd: home, home, env: {} })).code).toBe(1);
      } finally {
        chmodSync(root, 0o755);
      }
      expect(existsSync(join(home, ".alignfirst", "install"))).toBe(true);

      const retry = await runMain(["uninstall"], { cwd: home, home, env: {} });
      expect(retry.code, retry.stderr).toBe(0);
      expect(readdirSync(root)).toEqual([]);
    },
  );

  it("keeps the skills without a CLI install", async () => {
    const skill = join(home, ".agents", "skills", "alspec");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "manual\n");
    const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["alspec"]);
  });

  it("keeps every skill when manageSkills is false", async () => {
    writeStubRelease(packageVersion);
    expect((await install(["--no-link", "--with-skills"])).code).toBe(0);
    writeSettings(home, { manageSkills: false });
    const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual([...DEFAULT_SKILLS].sort());
  });
});

function install(args: string[]) {
  return runMain(["install", ...args], { cwd: home, home, env: { PATH: "" } });
}

/** The folders of `~/.agents/skills` that hold a `SKILL.md`. */
function installedSkills(): string[] {
  const root = join(home, ".agents", "skills");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => existsSync(join(root, name, "SKILL.md")))
    .sort();
}

function terminal(answer: string): Input {
  return Object.assign(Readable.from([answer]), { isTTY: true });
}

/** A complete release tree whose `main` returns STUB_EXIT_CODE, so no installation runs. */
function writeStubRelease(version: string): void {
  mkdirSync(join(releaseBin(store, version), ".."), { recursive: true });
  mkdirSync(join(releaseCli(store, version), ".."), { recursive: true });
  writeFileSync(releaseBin(store, version), "");
  writeFileSync(
    releaseCli(store, version),
    `export async function main() {\n  return ${STUB_EXIT_CODE};\n}\n`,
  );
}

function readSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, ".alignfirst", "settings.json"), "utf8"));
}
