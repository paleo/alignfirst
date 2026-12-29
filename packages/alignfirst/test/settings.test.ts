import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { awarenessOf, settingsOf, ticketHandoverOf } from "../src/settings.js";
import {
  configureGit,
  git,
  layoutContextOf,
  makeTempDir,
  runMain,
  writeSettings,
} from "./helpers.js";

const dirs: string[] = [];
let warn: MockInstance<typeof console.warn>;

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("an invalid property of settings.json", () => {
  it("is ignored with one warning when the command needs none of the invalid values", async () => {
    const { home, project } = makeFixture();
    const path = writeSettings(home, {
      autoUpdate: "yes",
      sync: { retryMs: -1 },
      project: { root: "" },
      code: { profiles: { broken: { harness: "bogus" } } },
    });
    const result = await runMain(["ticket", "78"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
    expect(warnings()).toHaveLength(4);
    for (const property of ["autoUpdate", "sync.retryMs", "project.root", "code.profiles.broken"])
      expect(
        warnings().filter((text) => text.includes(property) && text.includes(path)),
      ).toHaveLength(1);
  });

  it("prints no warning on a command that reads no settings", async () => {
    const { home, project } = makeFixture();
    writeSettings(home, { sync: { retryMs: -1 } });
    const result = await runMain(["code", "status", "--help"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
    expect(warnings()).toEqual([]);
  });

  it("fails a project command without --root, which needs project.root", async () => {
    const { home, project } = makeFixture();
    const path = writeSettings(home, { project: { root: 7 } });
    const failed = await runMain(["project", "list"], { cwd: project, home });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("project.root");
    expect(failed.stderr).toContain(path);
    const listed = await runMain(["project", "list", "--root", project], { cwd: project, home });
    expect(listed.code, listed.stderr).toBe(0);
  });
});

describe("the setting awareness", () => {
  it.each([
    [{ awareness: true }, true],
    [{ awareness: false }, false],
    [{}, false],
  ])("is a root boolean, false by default: %j", (settings, expected) => {
    const { home } = makeFixture();
    writeSettings(home, settings);
    expect(awarenessOf({ ...layoutContextOf(home), form: "alignfirst" })).toBe(expected);
    expect(warnings()).toEqual([]);
  });

  // An assistant that starts needs its guide more than the regular check.
  it("counts as false when it is invalid, with a warning, and the guide still renders", async () => {
    const { home, project } = makeFixture();
    writeSettings(home, { awareness: "yes" });
    const env = { CLAUDECODE: "1" };
    const result = await runMain(["assistant", "guide", "project"], { cwd: project, home, env });
    expect(result.code, result.stderr).toBe(0);
    expect(warnings()).toEqual([expect.stringContaining("awareness")]);
    expect(awarenessOf({ ...layoutContextOf(home), form: "alignfirst" })).toBe(false);
  });

  it("ignores the former key code.quotaCheck, with a warning that names the new key", () => {
    const { home } = makeFixture();
    writeSettings(home, { code: { quotaCheck: true } });
    const ctx = { ...layoutContextOf(home), form: "alignfirst" };
    expect(awarenessOf(ctx)).toBe(false);
    expect(settingsOf(ctx).code).toEqual({});
    expect(warnings()).toEqual([expect.stringMatching(/quotaCheck.*awareness/s)]);
  });
});

describe("the setting ticketHandover", () => {
  it.each([
    [{}, "auto"],
    [{ ticketHandover: "auto" }, "auto"],
    [{ ticketHandover: "manual" }, "manual"],
  ])("is a root value, auto by default: %j", (settings, expected) => {
    const { home } = makeFixture();
    writeSettings(home, settings);
    expect(ticketHandoverOf({ ...layoutContextOf(home), form: "alignfirst" })).toBe(expected);
    expect(warnings()).toEqual([]);
  });

  // A user who wrote the key meant to set it: a fallback to the default would spend tokens unasked.
  it("counts as manual when it is invalid, with a warning", () => {
    const { home } = makeFixture();
    writeSettings(home, { ticketHandover: "never" });
    expect(ticketHandoverOf({ ...layoutContextOf(home), form: "alignfirst" })).toBe("manual");
    expect(warnings()).toEqual([expect.stringContaining("ticketHandover")]);
  });
});

describe("a settings.json that is not a JSON object", () => {
  it.each([
    ["bad json", "must contain valid JSON"],
    ["[]", "must contain an object"],
  ])("blocks every command but the diagnosis ones: %j", async (content, problem) => {
    const { home, project } = makeFixture();
    const path = writeRawSettings(home, "settings.json", content);
    for (const args of [["ticket", "78"], ["code", "quota"], ["project", "list"], ["sync"]]) {
      const result = await runMain(args, { cwd: project, home });
      expect(result.code, args.join(" ")).toBe(1);
      expect(result.stderr).toContain(`invalid settings file ${path}: ${problem}`);
    }
    for (const args of [
      ["--version"],
      ["--help"],
      ["config"],
      ["setup"],
      ["setup", "guide"],
      ["setup", "guide", "settings"],
      ["setup", "status"],
    ])
      expect((await runMain(args, { cwd: project, home })).code, args.join(" ")).toBe(0);
    const status = await runMain(["code", "status", "--no-ticket"], { cwd: project, home });
    expect(status.stderr).toContain("no session file");
    expect(status.stderr).not.toContain("invalid settings file");
    const doctor = await runMain(["doctor"], { cwd: project, home });
    expect(doctor.stdout).toContain(`[error] Settings: invalid settings file ${path}`);
    const report = await runMain(["setup", "status"], { cwd: project, home });
    expect(report.stdout).toContain(`invalid settings file ${path}`);
    expect(warnings()).toEqual([]);
  });

  it("runs the help of every command, without writing anything", async () => {
    const { root, home, project } = makeFixture();
    writeRawSettings(home, "settings.json", "bad json");
    const before = listTree(root);
    for (const args of HELP_COMMANDS) {
      const result = await runMain([...args, "--help"], { cwd: project, home });
      expect(result.code, `${args.join(" ")}: ${result.stderr}`).toBe(0);
      expect(result.stdout, args.join(" ")).not.toBe("");
    }
    const short = await runMain(["sync", "-h"], { cwd: project, home });
    expect(short.code, short.stderr).toBe(0);
    expect(listTree(root)).toEqual(before);
  });

  it("describes no profile in the help of code", async () => {
    const { home, project } = makeFixture();
    const path = writeRawSettings(home, "settings.json", "bad json");
    const result = await runMain(["code", "--help"], {
      cwd: project,
      home,
      env: { CLAUDECODE: "1" },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`unavailable: invalid settings file ${path}`);
    expect(result.stdout).not.toContain("Effective profile");
  });

  it("blocks a command whose --help follows the -- terminator", async () => {
    const { home, project } = makeFixture();
    writeRawSettings(home, "settings.json", "bad json");
    const result = await runMain(["docmap", "--", "--help"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("invalid settings file");
  });

  it("never launches with the old file or the built-ins", async () => {
    const { home, project } = makeFixture();
    const path = writeRawSettings(home, "settings.json", '{ "code": {}, }');
    writeLegacySettings(home, {
      code: { fallbackProfile: "old", profiles: { old: { harness: "pi" } } },
    });
    const result = await runMain(["code", "new", "--message", "go"], {
      cwd: project,
      home,
      env: { CLAUDECODE: "1" },
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`invalid settings file ${path}`);
    expect(existsSync(join(project, ".plans", "_sessions"))).toBe(false);
  });
});

describe("the old file aligndev.settings.json", () => {
  it("blocks the commands when it is not valid JSON while in use", async () => {
    const { home, project } = makeFixture();
    const legacy = writeRawSettings(home, "aligndev.settings.json", "{");
    const result = await runMain(["ticket", "78"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`invalid settings file ${legacy}: must contain valid JSON`);
    const doctor = await runMain(["doctor"], { cwd: project, home });
    expect(doctor.stdout).toContain(`[error] Settings: invalid settings file ${legacy}`);
    const report = await runMain(["setup", "status"], { cwd: project, home });
    expect(report.stdout).toContain(`invalid settings file ${legacy}`);
  });

  it("does not block the commands when it is not valid JSON but unused", async () => {
    const { home, project } = makeFixture();
    writeSettings(home, { code: {} });
    writeRawSettings(home, "aligndev.settings.json", "{");
    const result = await runMain(["ticket", "78"], { cwd: project, home });
    expect(result.code, result.stderr).toBe(0);
  });

  it("supplies code and project.root while settings.json defines neither, and pins nothing", async () => {
    const { home, project } = makeFixture();
    writeSettings(home, { sync: { retryMs: 1000 } });
    mkdirSync(join(home, "projects"));
    writeLegacySettings(home, {
      cliVersion: "0.0.1-pinned",
      projectsRoot: "~/projects",
      code: { fallbackProfile: "old", profiles: { old: { harness: "pi" } } },
    });
    const list = await runMain(["project", "list", "--json"], { cwd: project, home });
    expect(list.code, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout).root).toBe(join(home, "projects"));
    expect(warnings()).toEqual([expect.stringContaining("aligndev.settings.json")]);
    const help = await runMain(["code", "--help"], { cwd: project, home });
    expect(help.code, help.stderr).toBe(0);
    expect(help.stdout).toContain("Effective profile: old");
  });

  it("is ignored, without a warning, once settings.json defines code or project", async () => {
    const { home, project } = makeFixture();
    mkdirSync(join(home, "projects"), { recursive: true });
    writeLegacySettings(home, { projectsRoot: "~/projects" });
    for (const settings of [{ code: {} }, { code: 5 }, { project: {} }]) {
      writeSettings(home, settings);
      warn.mockClear();
      const list = await runMain(["project", "list", "--json"], { cwd: project, home });
      expect(list.code, list.stderr).toBe(0);
      expect(JSON.parse(list.stdout).root).toBe(project);
      expect(warnings().filter((text) => text.includes("aligndev.settings.json"))).toEqual([]);
    }
  });

  it("ignores one of its invalid profiles, with a warning naming the old file", async () => {
    const { home, project } = makeFixture();
    const legacy = writeLegacySettings(home, {
      code: { profiles: { ok: { harness: "pi" }, broken: { harness: "bogus" } } },
    });
    const valid = await runMain(["code", "--help", "--profile", "ok"], { cwd: project, home });
    expect(valid.code, valid.stderr).toBe(0);
    const broken = warnings().filter((text) => text.includes("code.profiles.broken"));
    expect(broken).toEqual([expect.stringContaining(legacy)]);
    const ignored = await runMain(["code", "--help", "--profile", "broken"], {
      cwd: project,
      home,
    });
    expect(ignored.code).toBe(1);
    expect(ignored.stderr).toContain("code.profiles.broken");
    expect(ignored.stderr).toContain(legacy);
  });
});

const HELP_COMMANDS = [
  ["context"],
  ["guide"],
  ["ticket"],
  ["sync"],
  ["docmap"],
  ["conventions"],
  ["workspace"],
  ["dev"],
  ["plans"],
  ["plans", "auto-archive"],
  ["assistant"],
  ["assistant", "guide"],
  ["assistant", "context"],
  ["code"],
  ["code", "new"],
  ["code", "quota"],
  ["code", "models"],
  ["project"],
  ["project", "list"],
  ["companion"],
  ["companion", "register"],
  ["setup", "init"],
  ["setup", "instructions"],
];

interface Fixture {
  root: string;
  home: string;
  project: string;
}

function makeFixture(): Fixture {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const root = makeTempDir("alignfirst-settings-");
  dirs.push(root);
  configureGit(root);
  const home = join(root, "home");
  const project = join(root, "project");
  mkdirSync(join(project, ".plans"), { recursive: true });
  git(project, "init", "--quiet");
  return { root, home, project };
}

function listTree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

function warnings(): string[] {
  return warn.mock.calls.map(([text]) => String(text));
}

function writeLegacySettings(home: string, settings: object): string {
  const path = join(home, ".alignfirst", "aligndev.settings.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings));
  return path;
}

function writeRawSettings(home: string, name: string, content: string): string {
  const path = join(home, ".alignfirst", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}
