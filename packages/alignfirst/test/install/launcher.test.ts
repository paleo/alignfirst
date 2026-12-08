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
    expect(selectPathEntry(home, `${brewBin}:${homeBin}:${localBin}`)).toEqual({
      path: join(homeBin, "alignfirst"),
      onPath: true,
    });
  });

  it("skips a personal directory that holds a foreign alignfirst", () => {
    writeExecutable(join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`).path).toBe(join(localBin, "alignfirst"));
  });

  it("reuses a personal directory whose alignfirst links to the launcher", () => {
    symlinkSync(storeOf(home).launcher, join(homeBin, "alignfirst"));
    expect(selectPathEntry(home, `${homeBin}:${localBin}`).path).toBe(join(homeBin, "alignfirst"));
  });

  it("falls back to the directory of brew, before ~/.local/bin outside PATH", () => {
    expect(selectPathEntry(home, `/usr/bin:${brewBin}`).path).toBe(join(brewBin, "alignfirst"));
  });

  it("ends with ~/.local/bin, reported off PATH", () => {
    expect(selectPathEntry(home, "/usr/bin")).toEqual({
      path: join(localBin, "alignfirst"),
      onPath: false,
    });
  });

  it("fails when ~/.local/bin holds a foreign alignfirst", () => {
    writeExecutable(join(localBin, "alignfirst"));
    expect(() => selectPathEntry(home, "/usr/bin")).toThrow(CliError);
  });
});

function writeExecutable(path: string): void {
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
}
