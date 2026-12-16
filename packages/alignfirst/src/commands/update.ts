import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { addReleaseUnderLock } from "../install/add-release.js";
import { writeLauncher } from "../install/launcher.js";
import { readLatestVersion, runningRuntime } from "../install/package-manager.js";
import { pruneStore } from "../install/prune.js";
import {
  releaseBin,
  requireInstall,
  type RuntimeRecord,
  type Store,
  storeOf,
  withStoreLock,
  writeDefaultVersion,
  writeInstallRecord,
} from "../install/store.js";
import { parseCommandArgs } from "../parse-args.js";
import { CLI_VERSION_PATTERN, peekReleaseSettings } from "../settings.js";
import { runSkillsUpdate } from "../skills/update-child.js";

export async function runUpdate(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} update [--skip-signature-check]\n`;
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        help: { type: "boolean", short: "h", default: false },
        "skip-signature-check": { type: "boolean", default: false },
      },
      strict: true,
    } as const),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  try {
    await update(ctx, values["skip-signature-check"]);
  } catch (error) {
    throw updateFailure(error);
  }
  return 0;
}

/**
 * Adds the `latest` release, makes it the default, records the runtime again, then prunes, in one
 * hold of the store lock: no concurrent `uninstall` or pruning can remove the release before it
 * becomes the default. Then, with the lock released, updates the skills through the new release,
 * which writes them only while it stays the release of a global call.
 */
async function update(ctx: CommandContext, skipSignatureCheck: boolean): Promise<void> {
  const store = storeOf(ctx.home);
  requireInstall(store, ctx.runnerForm);
  const runtime = runningRuntime();
  const latest = readLatestVersion(runtime, store.root, ctx.env);
  if (!CLI_VERSION_PATTERN.test(latest))
    throw new CliError(`Error: the registry returned an invalid latest version: ${latest}`);
  const installed: RuntimeRecord = { kind: runtime.kind, path: realpathSync(runtime.path) };
  const machinePin = peekReleaseSettings(ctx.home).cliVersion;
  const { previous, pruned } = await withStoreLock(store, () => {
    const { record, defaultVersion: previous } = requireInstall(store, ctx.runnerForm);
    addReleaseUnderLock(store, latest, runtime, ctx.env, {
      skip: skipSignatureCheck,
      // `doctor` shows this error after a background update: the advice names the command.
      skipAdvice: `To skip it, run \`${ctx.form} update --skip-signature-check\`.`,
    });
    writeDefaultVersion(store, latest);
    writeInstallRecord(store, { ...record, runtime: installed });
    writeLauncher(store, installed);
    const pruned = pruneStore(store, {
      defaultVersion: latest,
      previousDefault: previous,
      machinePin,
    });
    return { previous, pruned };
  });
  ctx.stdout.write(
    latest === previous
      ? `alignfirst ${latest} is up to date.\n`
      : `alignfirst ${latest} is the default release, after ${previous}.\n`,
  );
  if (pruned.length > 0) ctx.stdout.write(`Pruned: ${pruned.join(", ")}.\n`);
  updateSkills(ctx, store, { runtime: installed, latest, machinePin });
}

interface SkillsUpdateSource {
  runtime: RuntimeRecord;
  latest: string;
  machinePin: string | undefined;
}

/** A machine pin on another release keeps that release running: its skills stay. */
function updateSkills(
  ctx: CommandContext,
  store: Store,
  { runtime, latest, machinePin }: SkillsUpdateSource,
): void {
  if (machinePin === undefined || machinePin === latest) {
    runSkillsUpdate(ctx, {
      runtime: runtime.path,
      bin: releaseBin(store, latest),
      cwd: store.root,
    });
    return;
  }
  ctx.stdout.write(`Pinned to ${machinePin}: the CLI and the skills stay on it.\n`);
}

/** The output of a failed update ends with a line that starts with `Error:`, for the diagnosis. */
function updateFailure(error: unknown): CliError {
  const [summary, ...details] = toPrefixedCliError(error).message.split("\n");
  return new CliError([...details, summary].join("\n"));
}
