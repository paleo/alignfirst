import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { CliError } from "../cli-error.js";
import { externalProcessBaseline } from "../launcher-env.js";
import type { RuntimeRecord } from "./store.js";

const PACKAGE_NAME = "alignfirst";
const OUTPUT_LIMIT = 64 * 1024 * 1024;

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

/** Verifies the registry signatures and attestations of the tree. Bun has no such check. */
export function auditSignatures(runtime: RuntimeRecord, directory: string, env: NodeJS.ProcessEnv) {
  if (runtime.kind === "bun") return;
  runManager(runtime, ["audit", "signatures"], directory, env, "the signature audit");
}

/** The version that the `latest` tag of the registry selects. */
export function readLatestVersion(runtime: RuntimeRecord, env: NodeJS.ProcessEnv): string {
  const args = runtime.kind === "bun" ? ["pm", "view"] : ["view"];
  return runManager(
    runtime,
    [...args, PACKAGE_NAME, "version"],
    undefined,
    env,
    "the version lookup",
  ).trim();
}

function runManager(
  runtime: RuntimeRecord,
  args: string[],
  cwd: string | undefined,
  env: NodeJS.ProcessEnv,
  operation: string,
): string {
  const manager = packageManagerOf(runtime);
  const child = spawnSync(manager, args, {
    cwd,
    env: externalProcessBaseline(env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: OUTPUT_LIMIT,
  });
  if (child.error !== undefined)
    throw new CliError(`Error: ${operation} failed: ${manager}: ${child.error.message}`);
  if (child.status !== 0) {
    const output = `${child.stdout}${child.stderr}`.trim();
    throw new CliError(
      `Error: ${operation} failed: \`${[manager, ...args].join(" ")}\` exited with ${child.status ?? child.signal}.${output === "" ? "" : `\n${output}`}`,
    );
  }
  return child.stdout;
}

/**
 * Bun is its own package manager. npm comes from the Node.js installation: beside the runtime, then
 * beside its real path, then on the `PATH` of the child.
 */
function packageManagerOf(runtime: RuntimeRecord): string {
  if (runtime.kind === "bun") return runtime.path;
  for (const directory of runtimeDirectories(runtime.path)) {
    const npm = join(directory, "npm");
    if (isExecutable(npm)) return npm;
  }
  return "npm";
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
