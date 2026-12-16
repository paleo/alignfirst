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
import { errorMessage } from "../../src/errors.js";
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
// STUB_VERSION, \`audit\` prints STUB_AUDIT_OUTPUT and exits with STUB_AUDIT_STATUS. Each call is
// logged.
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
if (command === "audit") {
  process.stdout.write(process.env.STUB_AUDIT_OUTPUT ?? "");
  process.exitCode = Number(process.env.STUB_AUDIT_STATUS ?? 0);
}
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

  // The outputs of npm 11.
  it.each([
    {
      failure: "an invalid signature",
      output:
        "1 package has an invalid registry signature:\n\nalignfirst@1.2.3 (https://registry.npmjs.org/)\n\n" +
        "Someone might have tampered with this package since it was published on the registry!\n",
      advised: false,
    },
    {
      failure: "an attestation of another package",
      output:
        "npm error code EATTESTATIONSUBJECT\nnpm error alignfirst@1.2.3 package name and version (PURL): " +
        "pkg:npm/alignfirst@1.2.3 doesn't match what was signed: pkg:npm/alignfirst@1.2.2\n",
      advised: false,
    },
    {
      failure: "a missing signing key",
      output:
        "npm error code EMISSINGSIGNATUREKEY\nnpm error alignfirst@1.2.3 has a registry signature with " +
        "keyid: SHA256:x but no corresponding public key can be found\n",
      advised: true,
    },
    {
      failure: "a missing signature",
      output:
        "1 package has a missing registry signature but the registry is providing signing keys:\n\n" +
        "alignfirst@1.2.3 (https://registry.npmjs.org/)\n",
      advised: true,
    },
  ])("on $failure, advises to skip the check: $advised", ({ output, advised }) => {
    const env = stubEnv({
      STUB_VERSION: VERSION,
      STUB_AUDIT_STATUS: "1",
      STUB_AUDIT_OUTPUT: output,
    });
    const check = { skip: false, skipAdvice: "<skip advice>" };
    let message = "";
    try {
      addReleaseUnderLock(store, VERSION, runtime, env, check);
    } catch (error) {
      message = errorMessage(error);
    }
    expect(message).toContain(output.trim());
    expect(message.includes(check.skipAdvice)).toBe(advised);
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
