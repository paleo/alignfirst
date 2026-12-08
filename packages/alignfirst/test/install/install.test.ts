import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { storeOf } from "../../src/install/store.js";
import { makeTempDir, runMain } from "../helpers.js";

let home: string | undefined;

afterEach(() => {
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
});

it("fails on a dangling settings symlink before any change to the store", async () => {
  home = makeTempDir("alignfirst-install-");
  mkdirSync(join(home, ".alignfirst"));
  symlinkSync(join(home, "missing.json"), join(home, ".alignfirst", "settings.json"));
  const result = await runMain(["install", "--no-link"], { cwd: home, home, env: { PATH: "" } });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("settings.json");
  expect(existsSync(storeOf(home).root)).toBe(false);
});
