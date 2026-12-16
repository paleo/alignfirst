import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CliError } from "../../src/cli-error.js";
import { selectPathEntry } from "../../src/install/launcher.js";
import { storeOf } from "../../src/install/store.js";
import { makeTempDir } from "../helpers.js";

let home: string;
let localBin: string;
let homeBin: string;
let brewBin: string;

beforeEach(() => {
  home = makeTempDir("alignfirst-path-entry-");
  localBin = join(home, ".local", "bin");
  homeBin = join(home, "bin");
  brewBin = join(home, "brew", "bin");
  for (const directory of [localBin, homeBin, brewBin]) mkdirSync(directory, { recursive: true });
  writeExecutable(join(brewBin, "brew"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("PATH entry selection", () => {
  it("takes the personal directory that comes first on PATH", () => {
    expect(selectPathEntry(home, `${brewBin}:${homeBin}:${localBin}`)).toBe(
      join(homeBin, "alignfirst"),
    );
  });

  it("skips a personal directory that holds a foreign alignfirst", () => {
    writeExecutable(join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`)).toBe(join(localBin, "alignfirst"));
  });

  it("reuses a personal directory whose alignfirst links to the launcher", () => {
    symlinkSync(storeOf(home).launcher, join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`)).toBe(join(homeBin, "alignfirst"));
  });

  it("takes a personal directory whose alignfirst is the link of a removed npm package", () => {
    symlinkSync("../lib/node_modules/alignfirst/bin/alignfirst.mjs", join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`)).toBe(join(homeBin, "alignfirst"));
  });

  it("skips a personal directory whose alignfirst links to another program", () => {
    symlinkSync(join(brewBin, "brew"), join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`)).toBe(join(localBin, "alignfirst"));
  });

  it("fails when ~/.local/bin holds a foreign alignfirst", () => {
    writeExecutable(join(localBin, "alignfirst"));
    expect(() => selectPathEntry(home, "/usr/bin")).toThrow(CliError);
  });
});

// macOS starts shells with a PATH that lacks ~/.local/bin, which does not exist by default.
describe("PATH entry selection on a macOS-like PATH", () => {
  let systemBin: string;

  beforeEach(() => {
    systemBin = join(home, "usr", "bin");
    mkdirSync(systemBin, { recursive: true });
    rmSync(localBin, { recursive: true });
  });

  afterEach(() => chmodSync(brewBin, 0o755));

  it("takes a writable Homebrew bin that holds brew", () => {
    expect(selectPathEntry(home, `${brewBin}:${systemBin}`)).toBe(join(brewBin, "alignfirst"));
  });

  it.skipIf(process.getuid?.() === 0)(
    "ends with ~/.local/bin when another account owns the Homebrew bin",
    () => {
      chmodSync(brewBin, 0o555);
      expect(selectPathEntry(home, `${brewBin}:${systemBin}`)).toBe(join(localBin, "alignfirst"));
    },
  );

  it("ends with ~/.local/bin without Homebrew", () => {
    expect(selectPathEntry(home, systemBin)).toBe(join(localBin, "alignfirst"));
  });
});

function writeExecutable(path: string): void {
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
}
