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
import { addRelease } from "../../src/install/add-release.js";
import { type RuntimeRecord, releaseBin, type Store, storeOf } from "../../src/install/store.js";
import { makeTempDir } from "../helpers.js";

const VERSION = "1.2.3";

// The npm beside the runtime: `install` writes a CLI that prints STUB_VERSION, `audit` exits with
// STUB_AUDIT_STATUS. Each call is logged.
const NPM_STUB = `#!/bin/sh
echo "$*" >> "$STUB_LOG"
case "$1" in
  install)
    mkdir -p node_modules/alignfirst/bin
    echo 'console.log(process.env.STUB_VERSION);' > node_modules/alignfirst/bin/alignfirst.mjs
    ;;
  audit)
    exit "\${STUB_AUDIT_STATUS:-0}"
    ;;
esac
`;

let dir: string;
let store: Store;
let runtime: RuntimeRecord;
let log: string;

beforeEach(() => {
  dir = makeTempDir("alignfirst-add-release-");
  store = storeOf(join(dir, "home"));
  const runtimeDir = join(dir, "runtime");
  mkdirSync(runtimeDir);
  symlinkSync(process.execPath, join(runtimeDir, "node"));
  writeFileSync(join(runtimeDir, "npm"), NPM_STUB);
  chmodSync(join(runtimeDir, "npm"), 0o755);
  runtime = { kind: "node", path: join(runtimeDir, "node") };
  log = join(dir, "npm.log");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("adding a release", () => {
  it("installs, audits and checks the release once, then moves it to releases/", async () => {
    const env = stubEnv({ STUB_VERSION: VERSION });
    await addRelease(store, VERSION, runtime, env);
    await addRelease(store, VERSION, runtime, env);
    expect(existsSync(releaseBin(store, VERSION))).toBe(true);
    expect(existsSync(join(store.staging, VERSION))).toBe(false);
    expect(npmCalls()).toEqual(["install", "audit"]);
  });

  it.each([
    ["a failing signature audit", { STUB_VERSION: VERSION, STUB_AUDIT_STATUS: "1" }],
    ["a staged CLI that prints another version", { STUB_VERSION: "9.9.9" }],
  ])("leaves no release after %s", async (_, variables) => {
    await expect(addRelease(store, VERSION, runtime, stubEnv(variables))).rejects.toThrow(CliError);
    expect(existsSync(join(store.releases, VERSION))).toBe(false);
    expect(existsSync(join(store.staging, VERSION))).toBe(false);
  });
});

function stubEnv(variables: Record<string, string>): NodeJS.ProcessEnv {
  return { PATH: "/usr/bin:/bin", STUB_LOG: log, ...variables };
}

function npmCalls(): string[] {
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ")[0]);
}
