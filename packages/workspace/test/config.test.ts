import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  configFamilyExists,
  readConfigFile,
  resolveConfigFamily,
  resolveDevServerLimit,
  validateWorkspaceSettings,
} from "../src/config.js";
import { ConfigError } from "../src/errors.js";
import type { WorkspaceManifest } from "../src/workspace-config-types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("distinguishes absence, broken links, ambiguity and strict JSON/JSONC without rewriting", () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-config-"));
  dirs.push(dir);
  const json = join(dir, "settings.json");
  const jsonc = join(dir, "settings.jsonc");
  expect(resolveConfigFamily(dir, "settings")).toEqual({ path: json, exists: false });
  symlinkSync(join(dir, "missing"), jsonc);
  expect(configFamilyExists(dir, "settings")).toBe(true);
  expect(() => readConfigFile(resolveConfigFamily(dir, "settings").path)).toThrow(ConfigError);
  writeFileSync(json, "{}");
  expect(() => resolveConfigFamily(dir, "settings")).toThrow(ConfigError);
  rmSync(jsonc);
  const text = '{/* comment */ "__proto__":"literal",}';
  writeFileSync(json, text);
  expect(() => readConfigFile(json)).toThrow(ConfigError);
  rmSync(json);
  writeFileSync(jsonc, text);
  expect(Object.entries(readConfigFile(jsonc) ?? {})).toContainEqual(["__proto__", "literal"]);
  expect(readFileSync(jsonc, "utf8")).toBe(text);
  writeFileSync(jsonc, '{"key": BROKEN}');
  expect(() => readConfigFile(jsonc)).toThrow(ConfigError);
});

it("resolves safe nonnegative startup limits without reading ambient values", async () => {
  const binding = { env: "DEV_LIMIT", default: 5 };
  expect(resolveDevServerLimit(undefined, {})).toBeUndefined();
  expect(resolveDevServerLimit(0, {})).toBe(0);
  expect(resolveDevServerLimit(binding, {})).toBe(5);
  expect(resolveDevServerLimit(binding, { DEV_LIMIT: "0" })).toBe(0);
  expect(resolveDevServerLimit(binding, { DEV_LIMIT: "0002" })).toBe(2);
  expect(resolveDevServerLimit(binding, { DEV_LIMIT: String(Number.MAX_SAFE_INTEGER) })).toBe(
    Number.MAX_SAFE_INTEGER,
  );
  for (const value of [
    "",
    "-1",
    "+1",
    "1.5",
    "1e2",
    " 1",
    "1 ",
    "1\n",
    "9007199254740992",
    "PRIVATE",
  ]) {
    const attempt = Promise.resolve().then(() =>
      resolveDevServerLimit(binding, { DEV_LIMIT: value }),
    );
    await expect(attempt).rejects.toThrow(ConfigError);
    await expect(attempt).rejects.not.toThrow("PRIVATE");
  }
});

it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY])(
  "rejects the startup limit %s, literal or as a default",
  (value) => {
    const binding = { env: "DEV_LIMIT", default: value };
    for (const maxConcurrentDevServers of [value, binding])
      expect(() =>
        validateWorkspaceSettings(
          { devServer: { servers: [], maxConcurrentDevServers } },
          "recipe",
        ),
      ).toThrow(ConfigError);
  },
);

it("checks source-independent recipe semantics after structural validation", () => {
  const spawn = {
    kind: "spawn" as const,
    name: "api",
    exec: { run: "true" },
    ready: { log: "ready" },
  };
  const cases: WorkspaceManifest[] = [
    { devServer: { servers: [spawn, spawn] } },
    { devServer: { servers: [{ ...spawn, port: "unknown" }] } },
    { devServer: { servers: [{ ...spawn, ready: { log: "[" } }] } },
    { devServer: { servers: [{ ...spawn, error: { log: "[" } }] } },
    {
      devServer: {
        servers: [spawn],
        ports: { first: 8100, last: 8199, declare: [{ name: "api", mainWorktree: 8200 }] },
      },
    },
    {
      workspace: { gitignoredFiles: [{ path: "config/.env", source: { kind: "mainWorktree" } }] },
      devServer: {
        servers: [spawn],
        runFiles: [{ path: "config/./.env", source: { kind: "committed", path: "template" } }],
      },
    },
  ];
  for (const settings of cases)
    expect(() => validateWorkspaceSettings(settings, "recipe")).toThrow(ConfigError);
});

it.each([0, 1.5, 525_601, "forever"])("rejects maxDurationMinutes %j", (maxDurationMinutes) => {
  expect(() =>
    validateWorkspaceSettings(
      { devServer: { servers: [], maxDurationMinutes: maxDurationMinutes as never } },
      "recipe",
    ),
  ).toThrow(ConfigError);
});

it.each([1, 525_600, "unlimited"] as const)(
  "accepts maxDurationMinutes %j",
  (maxDurationMinutes) => {
    expect(() =>
      validateWorkspaceSettings({ devServer: { servers: [], maxDurationMinutes } }, "recipe"),
    ).not.toThrow();
  },
);

it.each(["workspace-setup", "dev-max-duration", "dev-server-watchdog"])(
  "does not reject server name %s during manifest validation",
  (name) => {
    expect(() =>
      validateWorkspaceSettings(
        {
          devServer: {
            servers: [{ kind: "spawn", name, exec: { run: "true" }, ready: { log: "ready" } }],
          },
        },
        "recipe",
      ),
    ).not.toThrow();
  },
);
