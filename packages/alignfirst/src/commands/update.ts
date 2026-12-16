import { realpathSync } from "node:fs";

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
import { parseBareCommandArgs } from "../parse-args.js";
import { CLI_VERSION_PATTERN, peekReleaseSettings } from "../settings.js";
import { type SkillsManagement, skillsManagementOf } from "../skills/management.js";
import { skippedReport, writeSkillsReport } from "../skills/report.js";
import { runSkillsUpdate } from "../skills/update-child.js";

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

/**
 * Adds the `latest` release, makes it the default, records the runtime again, then prunes, in one
 * hold of the store lock: no concurrent `uninstall` or pruning can remove the release before it
 * becomes the default. Then, with the lock released, updates the skills through the new release,
 * which writes them only while it stays the release of a global call.
 */
async function update(ctx: CommandContext): Promise<void> {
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
    addReleaseUnderLock(store, latest, runtime, ctx.env);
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
  writeSkillsReport(ctx, skippedReport(`cliVersion ${machinePin} pins the CLI release`));
  ctx.stderr.write(
    `Warning: cliVersion ${machinePin} in ~/.alignfirst/settings.json still selects the pinned release.\n`,
  );
  warnPinnedSkillsConflict(ctx);
}

function warnPinnedSkillsConflict(ctx: CommandContext): void {
  let management: SkillsManagement;
  try {
    management = skillsManagementOf(ctx);
  } catch {
    return;
  }
  if (management.state !== "conflict") return;
  const { path, managedEntries } = management.lock;
  ctx.stderr.write(
    `Warning: ${path} tracks ${managedEntries.join(", ")}. Run \`alignfirst doctor\` outside a ` +
      "project under the pinned release before removing any skills.\n",
  );
}

/** The output of a failed update ends with a line that starts with `Error:`, for the diagnosis. */
function updateFailure(error: unknown): CliError {
  const [summary, ...details] = toPrefixedCliError(error).message.split("\n");
  return new CliError([...details, summary].join("\n"));
}
