import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CliError, toCliError } from "../cli-error.js";
import { externalProcessBaseline } from "../launcher-env.js";
import { auditSignatures, installTree } from "./package-manager.js";
import {
  hasRelease,
  lastUsedMarker,
  releaseDir,
  type RuntimeRecord,
  type Store,
  touch,
  treeBin,
  withStoreLock,
} from "./store.js";

const VERSION_CHECK_TIMEOUT_MS = 60_000;

/**
 * Adds the exact release `version` to the store, through `staging/` and a rename. Another session
 * that adds the same release waits on the store lock, then finds it.
 */
export async function addRelease(
  store: Store,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (hasRelease(store, version)) return;
  await withStoreLock(store, () => {
    if (hasRelease(store, version)) return;
    // Under the lock, no other session stages: what remains was interrupted.
    rmSync(store.staging, { recursive: true, force: true });
    const staged = join(store.staging, version);
    try {
      stageRelease(staged, version, runtime, env);
      mkdirSync(store.releases, { recursive: true });
      renameSync(staged, releaseDir(store, version));
    } catch (error) {
      rmSync(staged, { recursive: true, force: true });
      throw new CliError(
        `Error: cannot add alignfirst ${version} to ${store.root}: ${reasonOf(error)}`,
      );
    }
  });
}

function stageRelease(
  staged: string,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
): void {
  mkdirSync(staged, { recursive: true });
  writeFileSync(
    join(staged, "package.json"),
    `${JSON.stringify({ private: true, dependencies: { alignfirst: version } }, undefined, 2)}\n`,
  );
  installTree(runtime, staged, env);
  auditSignatures(runtime, staged, env);
  assertStagedVersion(staged, version, runtime, env);
  touch(lastUsedMarker(staged));
}

function assertStagedVersion(
  staged: string,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
): void {
  const child = spawnSync(runtime.path, [treeBin(staged), "--version"], {
    cwd: staged,
    env: externalProcessBaseline(env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: VERSION_CHECK_TIMEOUT_MS,
  });
  if (child.status === 0 && child.stdout.trim() === version) return;
  const output = `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
  const detail = child.error?.message ?? (output === "" ? `exit code ${child.status}` : output);
  throw new CliError(`the staged CLI does not print ${version}: ${detail}`);
}

function reasonOf(error: unknown): string {
  return toCliError(error).message.replace(/^Error: /, "");
}
