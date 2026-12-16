import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CliError } from "../../src/cli-error.js";
import { addRelease, addReleaseUnderLock } from "../../src/install/add-release.js";
import {
  type RuntimeRecord,
  releaseBin,
  releaseCli,
  type Store,
  storeOf,
} from "../../src/install/store.js";
import { makeTempDir } from "../helpers.js";

const VERSION = "1.2.3";
const CHECKED = { skip: false, skipAdvice: "" };

// npm's script, as Node.js installs it: \`bin/npm\` links to it. \`install\` writes a CLI that prints
// STUB_VERSION, \`audit\` exits with STUB_AUDIT_STATUS. Each call is logged.
const NPM_STUB = `#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
const [command] = process.argv.slice(2);
appendFileSync(process.env.STUB_LOG, \`\${command}\\n\`);
if (command === "install") {
  mkdirSync("node_modules/alignfirst/bin", { recursive: true });
  mkdirSync("node_modules/alignfirst/dist", { recursive: true });
  writeFileSync("node_modules/alignfirst/bin/alignfirst.mjs", "console.log(process.env.STUB_VERSION);");
  writeFileSync("node_modules/alignfirst/dist/cli.js", "");
}
if (command === "audit") process.exitCode = Number(process.env.STUB_AUDIT_STATUS ?? 0);
`;

// A Node.js that npm's shebang would select from \`PATH\`, and that fails.
const FOREIGN_NODE = `#!/bin/sh
echo "foreign node" >&2
exit 1
`;

let dir: string;
let store: Store;
let runtime: RuntimeRecord;
let log: string;
let foreignBin: string;

beforeEach(() => {
  dir = makeTempDir("alignfirst-add-release-");
  store = storeOf(join(dir, "home"));
  const runtimeDir = join(dir, "runtime");
  mkdirSync(join(runtimeDir, "npm-package"), { recursive: true });
  symlinkSync(process.execPath, join(runtimeDir, "node"));
  writeExecutable(join(runtimeDir, "npm-package", "npm-cli.js"), NPM_STUB);
  symlinkSync(join("npm-package", "npm-cli.js"), join(runtimeDir, "npm"));
  runtime = { kind: "node", path: join(runtimeDir, "node") };
  foreignBin = join(dir, "foreign-bin");
  mkdirSync(foreignBin);
  writeExecutable(join(foreignBin, "node"), FOREIGN_NODE);
  log = join(dir, "npm.log");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("adding a release", () => {
  it("installs, audits and checks the release once, then moves it to releases/", () => {
    const env = stubEnv({ STUB_VERSION: VERSION });
    addReleaseUnderLock(store, VERSION, runtime, env, CHECKED);
    addReleaseUnderLock(store, VERSION, runtime, env, CHECKED);
    expect(existsSync(releaseBin(store, VERSION))).toBe(true);
    expect(existsSync(join(store.staging, VERSION))).toBe(false);
    expect(npmCalls()).toEqual(["install", "audit"]);
  });

  it("replaces an incomplete tree of the release", () => {
    mkdirSync(join(store.releases, VERSION, "node_modules", "alignfirst", "bin"), {
      recursive: true,
    });
    writeFileSync(releaseBin(store, VERSION), "");
    addReleaseUnderLock(store, VERSION, runtime, stubEnv({ STUB_VERSION: VERSION }), CHECKED);
    expect(existsSync(releaseCli(store, VERSION))).toBe(true);
  });

  it("refuses to recreate a store that uninstall removed", async () => {
    await expect(
      addRelease(store, VERSION, runtime, stubEnv({ STUB_VERSION: VERSION }), CHECKED),
    ).rejects.toThrow(CliError);
    expect(existsSync(store.root)).toBe(false);
  });

  it.each([
    ["a failing signature audit", { STUB_VERSION: VERSION, STUB_AUDIT_STATUS: "1" }],
    ["a staged CLI that prints another version", { STUB_VERSION: "9.9.9" }],
  ])("leaves no release after %s", (_, variables) => {
    expect(() => addReleaseUnderLock(store, VERSION, runtime, stubEnv(variables), CHECKED)).toThrow(
      CliError,
    );
    expect(existsSync(join(store.releases, VERSION))).toBe(false);
    expect(existsSync(join(store.staging, VERSION))).toBe(false);
  });
});

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

/** npm's shebang would find the foreign Node.js first. */
function stubEnv(variables: Record<string, string>): NodeJS.ProcessEnv {
  return { PATH: `${foreignBin}:/usr/bin:/bin`, STUB_LOG: log, ...variables };
}

function npmCalls(): string[] {
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ")[0]);
}
