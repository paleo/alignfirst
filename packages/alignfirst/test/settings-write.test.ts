import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { CliError } from "../src/cli-error.js";
import { updateSettingsFile } from "../src/settings-write.js";
import { alignfirstHomeOf, makeTempDir } from "./helpers.js";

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
  updateSettingsFile(alignfirstHomeOf(home), (settings) => {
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
  expect(() => updateSettingsFile(alignfirstHomeOf(home), () => true)).toThrow(CliError);
  expect(readFileSync(path, "utf8")).toBe(content);
});

it("keeps the mode of the file, which the umask cannot widen", () => {
  writeFileSync(path, "{}");
  chmodSync(path, 0o600);
  const umask = process.umask(0o022);
  try {
    updateSettingsFile(alignfirstHomeOf(home), enableAutoUpdate);
  } finally {
    process.umask(umask);
  }
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

it("writes through a symlink to the target, and keeps the symlink", () => {
  const target = join(home, "dotfiles-settings.json");
  writeFileSync(target, "{}");
  symlinkSync(target, path);
  updateSettingsFile(alignfirstHomeOf(home), enableAutoUpdate);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ autoUpdate: true });
});

function enableAutoUpdate(settings: Record<string, unknown>): boolean {
  settings.autoUpdate = true;
  return true;
}
