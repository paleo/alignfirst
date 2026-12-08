import { realpathSync } from "node:fs";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { addRelease } from "../install/add-release.js";
import { writeLauncher } from "../install/launcher.js";
import { readLatestVersion, runningRuntime } from "../install/package-manager.js";
import { pruneStore } from "../install/prune.js";
import {
  requireInstall,
  type RuntimeRecord,
  storeOf,
  withStoreLock,
  writeDefaultVersion,
  writeInstallRecord,
} from "../install/store.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { CLI_VERSION_PATTERN, peekReleaseSettings } from "../settings.js";

export async function runUpdate(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} update\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  try {
    await update(ctx);
  } catch (error) {
    throw updateFailure(error);
  }
  return 0;
}

/** Makes the `latest` release the default, records the runtime again, then prunes. */
async function update(ctx: CommandContext): Promise<void> {
  const store = storeOf(ctx.home);
  const { record, defaultVersion: previous } = requireInstall(store, ctx.runnerForm);
  const runtime = runningRuntime();
  const latest = readLatestVersion(runtime, ctx.env);
  if (!CLI_VERSION_PATTERN.test(latest))
    throw new CliError(`Error: the registry returned an invalid latest version: ${latest}`);
  await addRelease(store, latest, runtime, ctx.env);
  const installed: RuntimeRecord = { kind: runtime.kind, path: realpathSync(runtime.path) };
  await withStoreLock(store, () => {
    writeDefaultVersion(store, latest);
    writeInstallRecord(store, { ...record, runtime: installed });
    writeLauncher(store, installed);
  });
  const machinePin = peekReleaseSettings(ctx.home).cliVersion;
  const pruned = await pruneStore(store, {
    defaultVersion: latest,
    previousDefault: previous,
    machinePin,
  });
  ctx.stdout.write(
    latest === previous
      ? `alignfirst ${latest} is up to date.\n`
      : `alignfirst ${latest} is the default release, after ${previous}.\n`,
  );
  if (pruned.length > 0) ctx.stdout.write(`Pruned: ${pruned.join(", ")}.\n`);
  if (machinePin !== undefined)
    ctx.stderr.write(
      `Warning: cliVersion ${machinePin} in ~/.alignfirst/settings.json still selects the pinned release.\n`,
    );
}

/** The output of a failed update ends with a line that starts with `Error:`, for the diagnosis. */
function updateFailure(error: unknown): CliError {
  const [summary, ...details] = toPrefixedCliError(error).message.split("\n");
  return new CliError([...details, summary].join("\n"));
}
