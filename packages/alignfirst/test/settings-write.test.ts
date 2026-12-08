import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { CliError } from "../src/cli-error.js";
import { updateSettingsFile } from "../src/settings-write.js";
import { makeTempDir } from "./helpers.js";

let home: string;
let path: string;

beforeEach(() => {
  home = makeTempDir("alignfirst-settings-write-");
  path = join(home, ".alignfirst", "settings.json");
  mkdirSync(join(home, ".alignfirst"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

it("keeps the other keys, their values and their order", () => {
  writeFileSync(path, '{"sync":{"retryMs":10},"cliVersion":"1.2.3","code":{"profiles":{}}}');
  updateSettingsFile(home, (settings) => {
    settings.autoUpdate = true;
    return true;
  });
  expect(Object.entries(JSON.parse(readFileSync(path, "utf8")))).toEqual([
    ["sync", { retryMs: 10 }],
    ["cliVersion", "1.2.3"],
    ["code", { profiles: {} }],
    ["autoUpdate", true],
  ]);
});

it.each(["{", "[]"])("fails on %s and leaves the file untouched", (content) => {
  writeFileSync(path, content);
  expect(() => updateSettingsFile(home, () => true)).toThrow(CliError);
  expect(readFileSync(path, "utf8")).toBe(content);
});
