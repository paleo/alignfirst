import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CliError, toCliError } from "../cli-error.js";
import { externalProcessBaseline } from "../launcher-env.js";
import { checkSignatures, installTree } from "./package-manager.js";
import {
  hasRelease,
  lastUsedMarker,
  readInstall,
  releaseDir,
  removeReleaseTree,
  type RuntimeRecord,
  type Store,
  touch,
  treeBin,
  treeCli,
  withStoreLock,
} from "./store.js";

const VERSION_CHECK_TIMEOUT_MS = 60_000;

export interface SignatureCheck {
  skip: boolean;
  /** How the user skips the check, as a sentence of its error. */
  skipAdvice: string;
}

/**
 * Adds the exact release `version` to an existing install. Another session that adds the same
 * release waits on the store lock, then finds it.
 */
export async function addRelease(
  store: Store,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
  signatureCheck: SignatureCheck,
): Promise<void> {
  if (hasRelease(store, version)) return;
  await withStoreLock(store, () => {
    // A concurrent `uninstall` removed the store: adding a release would recreate it.
    if (readInstall(store) === undefined)
      throw new CliError(`Error: the CLI is no longer installed in ${store.root}.`);
    addReleaseUnderLock(store, version, runtime, env, signatureCheck);
  });
}

/**
 * Adds the release when it is absent, through `staging/` and a rename. An incomplete tree of the
 * release is replaced. Requires the store lock, so the caller can activate the release in the same
 * hold.
 */
export function addReleaseUnderLock(
  store: Store,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
  signatureCheck: SignatureCheck,
): void {
  if (hasRelease(store, version)) return;
  if (existsSync(releaseDir(store, version))) removeReleaseTree(store, version);
  // Under the lock, no other session stages: what remains was interrupted.
  rmSync(store.staging, { recursive: true, force: true });
  const staged = join(store.staging, version);
  try {
    stageRelease(staged, version, runtime, env, signatureCheck);
    mkdirSync(store.releases, { recursive: true });
    renameSync(staged, releaseDir(store, version));
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw new CliError(`Error: cannot add alignfirst ${version}: ${reasonOf(error)}`);
  }
}

function stageRelease(
  staged: string,
  version: string,
  runtime: RuntimeRecord,
  env: NodeJS.ProcessEnv,
  signatureCheck: SignatureCheck,
): void {
  mkdirSync(staged, { recursive: true });
  writeFileSync(
    join(staged, "package.json"),
    `${JSON.stringify({ private: true, dependencies: { alignfirst: version } }, undefined, 2)}\n`,
  );
  installTree(runtime, staged, env);
  if (!signatureCheck.skip) checkSignatures(runtime, staged, env, signatureCheck.skipAdvice);
  assertStagedVersion(staged, version, runtime, env);
  if (!existsSync(treeCli(staged))) throw new CliError(`the staged tree has no ${treeCli(staged)}`);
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
