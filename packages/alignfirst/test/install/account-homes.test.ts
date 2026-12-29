import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as packageManager from "../../src/install/package-manager.js";
import {
  lastUsedMarker,
  releaseBin,
  releaseCli,
  releaseDir,
  type Store,
  storeOf,
} from "../../src/install/store.js";
import {
  makeTempDir,
  NPX_ENV,
  packageVersion,
  runMain,
  writeInstall,
  writeSettings,
} from "../helpers.js";

const PIN = "99.0.0";
const LONG_AGO = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

let base: string;
let home: string;
let otherHome: string;
let store: Store;

beforeEach(() => {
  base = makeTempDir("alignfirst-homes-");
  home = join(base, "home");
  otherHome = join(base, "other");
  mkdirSync(otherHome);
  store = storeOf(home);
  writeInstall(home);
  writeRelease(packageVersion);
  writeRelease(PIN);
  writeSkill();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

// The releases and the skills are shared: an instance that must not move pins its release.
describe.each([
  { calledFrom: "the default home", setIn: "the other home" },
  { calledFrom: "the other home", setIn: "the default home" },
])("from $calledFrom, with the settings of $setIn", ({ calledFrom, setIn }) => {
  const env = () => (calledFrom === "the other home" ? { ALIGNFIRST_HOME: otherHome } : {});
  const run = (args: string[]) => runMain(args, { cwd: base, home, env: { PATH: "", ...env() } });
  const configure = async (settings: object) => {
    if (setIn === "the default home") writeSettings(home, settings);
    else await useOtherHome(settings);
  };

  it("keeps a pinned release that is long unused", async () => {
    vi.spyOn(packageManager, "readLatestVersion").mockReturnValue(packageVersion);
    await configure({ cliVersion: PIN });
    writeRelease("98.0.0");
    for (const version of [PIN, "98.0.0"]) markUnused(version);
    const result = await run(["update"]);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(releaseDir(store, PIN))).toBe(true);
    expect(existsSync(releaseDir(store, "98.0.0"))).toBe(false);
  });

  it.each([{ cliVersion: PIN }, { manageSkills: false }, { manageSkills: "no" }])(
    "writes no skill under %j",
    async (settings) => {
      await configure(settings);
      expect((await run(["skills", "install"])).code).toBe(1);
      await run(["skills", "update"]);
      expect(installedSkills()).toEqual(["alspec"]);
      expect(readFileSync(skillFile(), "utf8")).toBe("installed\n");
    },
  );

  it("uninstalls the CLI and keeps the skills under manageSkills: false", async () => {
    await configure({ manageSkills: false });
    const result = await run(["uninstall"]);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(store.root)).toBe(false);
    expect(installedSkills()).toEqual(["alspec"]);
  });

  it("removes the skill links of the Claude directories of both homes on uninstall", async () => {
    const claude = join(base, "claude");
    const link = join(claude, "skills", "alspec");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(dirname(skillFile()), link);
    await configure({ code: { profiles: { work: { harness: "claude", configDir: claude } } } });
    const result = await run(["uninstall"]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills()).toEqual([]);
    expect(readdirSync(dirname(link))).toEqual([]);
  });

  it("advises no skills command that the pin would refuse", async () => {
    await configure({ cliVersion: PIN });
    const result = await run(["doctor"]);
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.split("\n").filter((line) => line.includes("] Skills: "));
    expect(lines.join("\n")).toContain(PIN);
    expect(lines.filter((line) => /skills (install|update)/.test(line))).toEqual([]);
  });
});

it("forgets the settings of a deleted home", async () => {
  await useOtherHome({ manageSkills: false });
  rmSync(otherHome, { recursive: true });
  const result = await runMain(["skills", "install"], { cwd: base, home, env: { PATH: "" } });
  expect(result.code, result.stderr).toBe(0);
});

/** Writes the settings, then calls the installed CLI once: the store learns of the home. */
async function useOtherHome(settings: object): Promise<void> {
  writeFileSync(
    join(otherHome, "settings.json"),
    JSON.stringify({ preferInstalled: true, ...settings }),
  );
  const env = { ...NPX_ENV, PATH: "", ALIGNFIRST_HOME: otherHome };
  await runMain(["conventions"], { cwd: base, home, env });
}

/** A complete release tree whose `main` does nothing. */
function writeRelease(version: string): void {
  for (const path of [releaseBin(store, version), releaseCli(store, version)])
    mkdirSync(dirname(path), { recursive: true });
  writeFileSync(releaseBin(store, version), "");
  writeFileSync(releaseCli(store, version), "export async function main() {\n  return 0;\n}\n");
}

function markUnused(version: string): void {
  const marker = lastUsedMarker(releaseDir(store, version));
  writeFileSync(marker, "");
  utimesSync(marker, LONG_AGO, LONG_AGO);
}

function skillFile(): string {
  return join(home, ".agents", "skills", "alspec", "SKILL.md");
}

function writeSkill(): void {
  mkdirSync(dirname(skillFile()), { recursive: true });
  writeFileSync(skillFile(), "installed\n");
}

function installedSkills(): string[] {
  const root = join(home, ".agents", "skills");
  return existsSync(root) ? readdirSync(root).sort() : [];
}
