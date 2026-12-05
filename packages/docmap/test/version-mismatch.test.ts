import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Invocation } from "../src/invocation.js";
import {
  type AlignfirstState,
  checkPinnedVersion,
  type PinnedVersionCheck,
  SettingsError,
} from "../src/version-mismatch.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const MINUTE = 60 * 1000;
const NPX: Invocation = {
  runtime: "node",
  manager: "npm",
  launcher: "packageRunner",
  target: { packageName: "alignfirst", binaryName: "alignfirst" },
};
const UPDATE_ARGV = [
  "npx",
  "-y",
  "skills",
  "update",
  "--global",
  "--yes",
  "--source",
  "paleo/alignfirst",
];

let home: string;
let starts: { argv: string[]; state: AlignfirstState | undefined }[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "docmap-version-mismatch-"));
  starts = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("checkPinnedVersion", () => {
  it.each([
    ["a direct launcher", { invocation: { ...NPX, launcher: "direct" as const } }, "error"],
    ["a prerelease running version", { runningVersion: "0.24.0-next.1" }, "error"],
    ["the ignore setting", {}, "ignore"],
  ])("checks nothing with %s", (_case, overrides, versionMismatch) => {
    installSkill("alspec", "0.23.1");
    writeSettings({ versionMismatch });
    expect(check(overrides)).toBeUndefined();
    expect(starts).toEqual([]);
  });

  it("checks nothing without a pinned skill", () => {
    installSkill("alspec", undefined);
    writeSettings({ versionMismatch: "error" });
    expect(check()).toBeUndefined();
  });

  it("reads the pin of the first pinned skill in list order", () => {
    installSkill("alspec", undefined);
    installSkill("alplan", "0.20.0");
    installSkill("alignfirst", "0.21.0");
    writeSettings({ versionMismatch: "error" });
    expect(check({ skills: ["alspec", "alplan", "alignfirst"] })).toContain("alignfirst@0.20.0");
  });

  it("does nothing when the versions are equal", () => {
    installSkill("alspec", "0.24.0");
    writeSettings({ versionMismatch: "error" });
    expect(check()).toBeUndefined();
  });

  it.each([
    ["older", "0.23.1"],
    ["newer", "0.25.0"],
  ])("blocks under error with a %s pin and names both fixes", (_case, pinned) => {
    installSkill("alspec", pinned);
    writeSettings({ versionMismatch: "error" });
    const message = check();
    expect(message).toContain("0.24.0");
    expect(message).toContain(`npm install -g alignfirst@${pinned}`);
    expect(message).toContain(UPDATE_ARGV.join(" "));
    expect(starts).toEqual([]);
  });

  it("records the attempt, then starts the update through the runner of the invocation", () => {
    installSkill("alspec", "0.23.1");
    expect(check()).toBeUndefined();
    expect(starts).toEqual([
      {
        argv: UPDATE_ARGV,
        state: {
          skillsUpdate: {
            alignfirst: { version: "0.24.0", attempts: 1, lastAttemptAt: NOW.toISOString() },
          },
        },
      },
    ]);
  });

  it("starts nothing when the pin is newer", () => {
    installSkill("alspec", "0.25.0");
    check();
    expect(starts).toEqual([]);
  });

  it("stops after the third attempt for a version", () => {
    installSkill("alspec", "0.23.1");
    for (let i = 0; i < 4; ++i) check({ now: new Date(NOW.getTime() + i * 20 * MINUTE) });
    expect(starts).toHaveLength(3);
  });

  it("counts a record for another version as empty", () => {
    installSkill("alspec", "0.23.1");
    writeState({
      skillsUpdate: {
        alignfirst: { version: "0.23.9", attempts: 3, lastAttemptAt: "2026-01-01T00:00:00.000Z" },
      },
    });
    check();
    expect(starts.map(({ state }) => state?.skillsUpdate?.alignfirst?.attempts)).toEqual([1]);
  });

  it.each([
    [14, 0],
    [15, 1],
  ])("waits fifteen minutes after an attempt of either package: %i minutes", (minutes, count) => {
    installSkill("alspec", "0.23.1");
    const aligndev = {
      version: "0.37.2",
      attempts: 1,
      lastAttemptAt: new Date(NOW.getTime() - minutes * MINUTE).toISOString(),
    };
    writeState({ skillsUpdate: { aligndev } });
    check();
    expect(starts).toHaveLength(count);
    if (count === 1) expect(readState().skillsUpdate?.aligndev).toEqual(aligndev);
  });

  it.each([
    ["starts nothing while another start holds the lock", 0, 0],
    ["replaces a lock left by a crashed start", 2, 1],
  ])("%s", (_case, lockAgeMinutes, count) => {
    installSkill("alspec", "0.23.1");
    mkdirSync(join(home, ".alignfirst"));
    const lock = join(home, ".alignfirst", "state.json.lock");
    writeFileSync(lock, "");
    const mtime = new Date(Date.now() - lockAgeMinutes * MINUTE);
    utimesSync(lock, mtime, mtime);
    check();
    expect(starts).toHaveLength(count);
  });

  it("starts nothing when the state file cannot be written", () => {
    installSkill("alspec", "0.23.1");
    mkdirSync(join(home, ".alignfirst", "state.json"), { recursive: true });
    check();
    expect(starts).toEqual([]);
  });

  it.each([
    ["an invalid versionMismatch value", '{ "versionMismatch": "warn" }'],
    ["a file that is not a JSON object", "[]"],
  ])("throws an error naming the settings file on %s", (_case, content) => {
    installSkill("alspec", "0.23.1");
    mkdirSync(join(home, ".alignfirst"));
    const file = join(home, ".alignfirst", "settings.json");
    writeFileSync(file, content);
    expect(() => check()).toThrow(SettingsError);
    expect(() => check()).toThrow(file);
  });

  it("warns about an unknown setting and keeps the others", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installSkill("alspec", "0.23.1");
    writeSettings({ versionMismatch: "error", versionMissmatch: "ignore" });
    expect(check()).toContain("0.23.1");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain("versionMissmatch");
  });
});

function check(overrides: Partial<PinnedVersionCheck> = {}): string | undefined {
  return checkPinnedVersion({
    packageName: "alignfirst",
    runningVersion: "0.24.0",
    skills: ["alspec"],
    invocation: NPX,
    home,
    cwd: home,
    env: {},
    now: NOW,
    startUpdate: (command, args) => {
      const file = join(home, ".alignfirst", "state.json");
      starts.push({
        argv: [command.executable, ...command.args, ...args],
        state: existsSync(file) ? readState() : undefined,
      });
    },
    ...overrides,
  });
}

function installSkill(name: string, cliVersion: string | undefined): void {
  const dir = join(home, ".agents", "skills", name);
  mkdirSync(dir, { recursive: true });
  const pin = cliVersion === undefined ? "" : `  cli-version: "${cliVersion}"\n`;
  writeFileSync(join(dir, "SKILL.md"), `---\nmetadata:\n  version: "5.0.0"\n${pin}---\n`);
}

function writeSettings(settings: object): void {
  mkdirSync(join(home, ".alignfirst"), { recursive: true });
  writeFileSync(join(home, ".alignfirst", "settings.json"), JSON.stringify(settings));
}

function writeState(state: AlignfirstState): void {
  mkdirSync(join(home, ".alignfirst"), { recursive: true });
  writeFileSync(join(home, ".alignfirst", "state.json"), JSON.stringify(state));
}

function readState(): AlignfirstState {
  return JSON.parse(readFileSync(join(home, ".alignfirst", "state.json"), "utf8"));
}
