import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { CliError } from "../cli-error.js";
import { errorMessage } from "../errors.js";
import { externalProcessBaseline } from "../launcher-env.js";
import type { RuntimeRecord } from "./store.js";

const PACKAGE_NAME = "alignfirst";
const OUTPUT_LIMIT = 64 * 1024 * 1024;
/**
 * What `npm audit signatures` prints for an invalid signature or attestation, then for an
 * attestation of another package or content. Other failures print neither.
 */
const INVALID_SIGNATURE_PATTERN = /might have tampered with|EATTESTATIONSUBJECT/;

/** The runtime of this process, with its path as launched. */
export function runningRuntime(): RuntimeRecord {
  return { kind: process.versions.bun === undefined ? "node" : "bun", path: process.execPath };
}

/** Installs the dependencies of `directory`, without dev-dependencies and lifecycle scripts. */
export function installTree(runtime: RuntimeRecord, directory: string, env: NodeJS.ProcessEnv) {
  const args =
    runtime.kind === "bun"
      ? ["install", "--production", "--ignore-scripts"]
      : ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"];
  runManager(runtime, args, directory, env, "the installation");
}

/**
 * Verifies the registry signatures and attestations of the tree. Bun has no such check. The error
 * mentions the option that skips the check, except for an invalid signature: skipping would install
 * a package that may be tampered with.
 */
export function checkSignatures(runtime: RuntimeRecord, directory: string, env: NodeJS.ProcessEnv) {
  if (runtime.kind === "bun") return;
  try {
    const args = ["audit", "signatures", "--no-json"];
    runManager(runtime, args, directory, env, "npm audit signatures");
  } catch (error) {
    const details = errorMessage(error).replace(/^Error: /, "");
    const summary = INVALID_SIGNATURE_PATTERN.test(details)
      ? "npm reports an invalid signature or attestation. A package may have been tampered with."
      : "npm could not verify the package signatures.\n" +
        "`install` and `update` have a --skip-signature-check option, for a trusted registry that " +
        "provides no signatures.";
    throw new CliError(`${summary}\n${details}`);
  }
}

/**
 * The version that the `latest` tag of the registry selects. The lookup runs in `directory`, out of
 * the caller's project, and names the tag and the output format, which the configuration cannot
 * change.
 */
export function readLatestVersion(
  runtime: RuntimeRecord,
  directory: string,
  env: NodeJS.ProcessEnv,
): string {
  const view = runtime.kind === "bun" ? ["pm", "view"] : ["view"];
  const output = runManager(
    runtime,
    [...view, `${PACKAGE_NAME}@latest`, "version", "--json"],
    directory,
    env,
    "the version lookup",
  );
  return parseVersionOutput(output);
}

function parseVersionOutput(output: string): string {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new CliError(`Error: the version lookup returned no JSON: ${output.trim()}`);
  }
  if (typeof value === "string") return value;
  throw new CliError(`Error: the version lookup returned no version: ${output.trim()}`);
}

function runManager(
  runtime: RuntimeRecord,
  args: string[],
  directory: string,
  env: NodeJS.ProcessEnv,
  operation: string,
): string {
  const manager = managerCommand(runtime, args, externalProcessBaseline(env));
  const child = spawnSync(manager.executable, manager.args, {
    cwd: directory,
    env: manager.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: OUTPUT_LIMIT,
  });
  const command = [manager.executable, ...manager.args].join(" ");
  if (child.error !== undefined)
    throw new CliError(`Error: ${operation} failed: \`${command}\`: ${child.error.message}`);
  if (child.status !== 0) {
    const output = `${child.stdout}${child.stderr}`.trim();
    throw new CliError(
      `Error: ${operation} failed: \`${command}\` exited with ${child.status ?? child.signal}.${output === "" ? "" : `\n${output}`}`,
    );
  }
  return child.stdout;
}

interface Command {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Bun is its own package manager. npm comes from the Node.js installation: beside the runtime, then
 * beside its real path, then on the `PATH` of the child. npm's `#!/usr/bin/env node` would select
 * the first Node.js of `PATH`: the runtime runs npm's script itself, or a wrapper script finds the
 * runtime's directory first on `PATH`.
 */
function managerCommand(runtime: RuntimeRecord, args: string[], env: NodeJS.ProcessEnv): Command {
  if (runtime.kind === "bun") return { executable: runtime.path, args, env };
  const npm = findNpm(runtime.path, env.PATH ?? "");
  if (npm === undefined)
    throw new CliError(`Error: npm is not found beside ${runtime.path} or on PATH.`);
  const script = realpathSync(npm);
  if (/\.[cm]?js$/.test(script)) return { executable: runtime.path, args: [script, ...args], env };
  const path = [dirname(runtime.path), env.PATH].filter((entry) => entry !== undefined);
  return { executable: npm, args, env: { ...env, PATH: path.join(delimiter) } };
}

function findNpm(runtimePath: string, path: string): string | undefined {
  const directories = [
    ...runtimeDirectories(runtimePath),
    ...path.split(delimiter).filter((directory) => directory !== ""),
  ];
  return directories.map((directory) => join(directory, "npm")).find(isExecutable);
}

function runtimeDirectories(path: string): string[] {
  const directories = [dirname(path)];
  try {
    const real = dirname(realpathSync(path));
    if (real !== directories[0]) directories.push(real);
  } catch {
    // A missing runtime leaves only its recorded directory.
  }
  return directories;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
