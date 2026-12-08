import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { releaseBin, releaseCli, type Store, storeOf } from "../../src/install/store.js";
import { acquirePidLock } from "../../src/pid-lock.js";
import { makeTempDir, NPX_ENV, packageVersion, runMain, writeSettings } from "../helpers.js";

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
});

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
