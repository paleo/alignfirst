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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Input } from "../../src/context.js";
import * as packageManager from "../../src/install/package-manager.js";
import { releaseBin, releaseCli, type Store, storeOf } from "../../src/install/store.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import { COMMAND_SKILLS } from "../../src/skills.js";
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
    expect(install.stdout).not.toContain("`alignfirst setup guide`");
    expect(readSettings().preferInstalled).toBe(true);
    const call = await runMain(["conventions"], { cwd: home, home, env: { ...NPX_ENV, PATH: "" } });
    expect(call.code, call.stderr).toBe(0);
  });

  it("omits the setup command when adding an already stored release by version", async () => {
    writeInstall(home);
    writeStubRelease(packageVersion);

    const result = await install([packageVersion]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("`alignfirst setup guide`");
    expect(installedSkills()).toEqual([]);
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
  it.each([
    { mode: "linked", flags: [], prompts: ["> Run `alignfirst setup guide`. What can I set up?"] },
    { mode: "unlinked", flags: ["--no-link"], prompts: [] },
  ])(
    "installs the command skills and shows the setup prompt only when linked ($mode)",
    async ({ flags, prompts }) => {
      writeStubRelease(packageVersion);
      const result = await runMain(["install", "--with-command-skills", ...flags], {
        cwd: home,
        home,
        env: { ...NPX_ENV, PATH: join(home, ".local", "bin") },
      });
      expect(result.code, result.stderr).toBe(0);
      expect(installedSkills()).toEqual([...COMMAND_SKILLS].sort());
      const guideLines = result.stdout.split("\n").filter((line) => line.includes("setup guide`"));
      expect(guideLines).toEqual(prompts);
    },
  );

  it("adds no skill and leaves an installed one unchanged without --with-command-skills", async () => {
    writeStubRelease(packageVersion);
    const skill = join(home, ".agents", "skills", "alspec");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "outdated\n");
    const result = await install(["--no-link"]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["alspec"]);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("outdated\n");
  });

  it.each([
    { installed: "no skill", names: [], suggestions: 1 },
    { installed: "alassistant alone", names: ["alassistant"], suggestions: 0 },
  ])("gives $suggestions skill install command with $installed", async ({ names, suggestions }) => {
    writeStubRelease(packageVersion);
    for (const name of names) {
      const skill = join(home, ".agents", "skills", name);
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "installed\n");
    }
    const result = await install(["--no-link"]);
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.split("\n");
    expect(lines.filter((line) => line.includes("skills install"))).toHaveLength(suggestions);
  });

  it.each([
    { mode: "plain install", flags: [], installOptions: "--skill alignfirst" },
    {
      mode: "--with-command-skills",
      flags: ["--with-command-skills"],
      installOptions: "--commands --skill alignfirst",
    },
    {
      mode: "--with-command-skills under an older pin",
      flags: ["--with-command-skills"],
      pin: "0.30.0",
    },
  ])(
    "leaves the conflict untouched and advises migration unless another release is pinned on $mode",
    async ({ flags, installOptions, pin }) => {
      writeStubRelease(packageVersion);
      if (pin !== undefined) {
        writeStubRelease(pin);
        writeSettings(home, { cliVersion: pin });
      }
      const lock = join(home, ".agents", ".skill-lock.json");
      mkdirSync(join(home, ".agents"), { recursive: true });
      const before = JSON.stringify({
        version: 3,
        skills: { alignfirst: { source: "paleo/alignfirst" } },
      });
      writeFileSync(lock, before);
      const result = await runMain(["install", "--no-link", ...flags], {
        cwd: home,
        home,
        env: { ...NPX_ENV, PATH: "" },
      });
      expect(result.code, result.stderr).toBe(0);
      expect(installedSkills()).toEqual([]);
      expect(readFileSync(lock, "utf8")).toBe(before);
      expect(result.stderr).toContain(lock);
      const commands = result.stderr
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /skills (remove|install)\b/.test(line));
      expect(commands).toEqual(
        installOptions === undefined
          ? []
          : [
              "npx -y skills remove --global --yes paleo/alignfirst",
              `alignfirst skills install ${installOptions}`,
            ],
      );
    },
  );
});

describe("an older release under a newer default release", () => {
  const newer = "99.0.0";

  it.each([
    { args: ["install", "--no-link"], code: 0 },
    { args: ["install", "--no-link", "--with-command-skills"], code: 0 },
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
    expect(result.stdout.indexOf("`alignfirst setup guide`")).toBeGreaterThan(
      result.stdout.indexOf(line),
    );
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });
});

describe("update under a different machine pin", () => {
  beforeEach(() => {
    writeInstall(home);
    writeStubRelease(packageVersion);
    writeSettings(home, { cliVersion: "0.1.0" });
    const latestVersion = vi
      .spyOn(packageManager, "readLatestVersion")
      .mockReturnValue(packageVersion);
    return () => latestVersion.mockRestore();
  });

  it("leaves the skills on the pinned release", async () => {
    const skill = join(home, ".agents", "skills", "alspec");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "outdated\n");
    const result = await runMain(["update"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["alspec"]);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("outdated\n");
  });
});

describe("a failing signature check", () => {
  const added = "99.0.0";

  beforeEach(() => {
    writeInstall(home);
    vi.spyOn(packageManager, "readLatestVersion").mockReturnValue(added);
    vi.spyOn(packageManager, "installTree").mockImplementation((_runtime, directory) => {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      const root = join(directory, "node_modules", "alignfirst");
      mkdirSync(join(root, "bin"), { recursive: true });
      mkdirSync(join(root, "dist"));
      writeFileSync(
        join(root, "bin", "alignfirst.mjs"),
        `console.log("${manifest.dependencies.alignfirst}");`,
      );
      writeFileSync(join(root, "dist", "cli.js"), "");
    });
    vi.spyOn(packageManager, "checkSignatures").mockImplementation(() => {
      throw new Error("<reason>\n<details>");
    });
    return () => vi.restoreAllMocks();
  });

  it.each([
    { args: ["install", "--no-link"], version: packageVersion },
    { args: ["install", added], version: added },
    { args: ["update"], version: added },
  ])("blocks $args unless the option skips it", async ({ args, version }) => {
    rmSync(join(store.releases, version), { recursive: true, force: true });
    const blocked = await runMain(args, { cwd: home, home, env: {} });
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("<reason>");
    expect(existsSync(releaseBin(store, version))).toBe(false);

    const skipping = [...args, "--skip-signature-check"];
    const skipped = await runMain(skipping, { cwd: home, home, env: {} });
    expect(skipped.code, skipped.stderr).toBe(0);
    expect(existsSync(releaseBin(store, version))).toBe(true);
  });

  it("appears in doctor with its reason after a background update", async () => {
    const update = await runMain(["update"], { cwd: home, home, env: {} });
    writeFileSync(store.updateLog, `${update.stdout}${update.stderr}`);
    const doctor = await runMain(["doctor"], { cwd: home, home, env: {} });
    const line = doctor.stdout.split("\n").find((text) => text.includes("<reason>"));
    expect(line).toContain(added);
    expect(doctor.stdout).not.toContain("<details>");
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
    expect((await install(["--no-link", "--with-command-skills"])).code).toBe(0);
    const foreign = join(home, ".agents", "skills", "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "foreign\n");
    const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual(["foreign"]);
  });

  it.runIf(process.getuid?.() !== 0)(
    "removes the CLI when a skill directory refuses the removal",
    async () => {
      writeStubRelease(packageVersion);
      mkdirSync(join(home, ".claude"));
      expect((await install(["--no-link", "--with-command-skills"])).code).toBe(0);
      const claudeSkills = join(home, ".claude", "skills");
      chmodSync(claudeSkills, 0o555);
      try {
        const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
        expect(result.code, result.stderr).toBe(0);
      } finally {
        chmodSync(claudeSkills, 0o755);
      }
      expect(existsSync(join(home, ".alignfirst", "install"))).toBe(false);
      expect(installedSkills()).toEqual([]);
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
    expect((await install(["--no-link", "--with-command-skills"])).code).toBe(0);
    writeSettings(home, { manageSkills: false });
    const result = await runMain(["uninstall"], { cwd: home, home, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual([...COMMAND_SKILLS].sort());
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
