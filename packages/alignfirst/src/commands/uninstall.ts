import { existsSync, rmSync } from "node:fs";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { unlinkLauncher } from "../install/launcher.js";
import {
  readInstall,
  readInstallRecord,
  type Store,
  storeOf,
  withStoreLock,
} from "../install/store.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { updateSettingsFile } from "../settings-write.js";
import { removeManagedSkills } from "../skills/operations.js";
import { type SkillsReport, writeSkillsReport } from "../skills/report.js";
import { runSkillsStep, writeSkillsStep } from "../skills/step.js";

/**
 * Removes `preferInstalled`, the managed skills, the `PATH` entry and the store, under the store
 * lock, which serializes the settings changes with `install`. It may run from a release it
 * deletes: once the store is gone, it loads no other module and reads no file of the package.
 */
export async function runUninstall(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} uninstall\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const store = storeOf(ctx.home);
  const existed = existsSync(store.root);
  const skills = await withStoreLock(store, () => removeAll(ctx, store)).catch((error: unknown) => {
    throw toPrefixedCliError(error);
  });
  if (skills !== undefined && skills.failures.length > 0) {
    writeSkillsReport(ctx, skills);
    throw new CliError(
      `Error: some skill directories refused the removal, so the CLI stays in ${store.root}. ` +
        `Fix them, then run \`${ctx.form} uninstall\` again.`,
    );
  }
  if (skills !== undefined) writeSkillsStep(ctx, skills);
  ctx.stdout.write(
    existed
      ? `Uninstalled the CLI: ${store.root} is removed.\n`
      : `The CLI is not installed: nothing to remove in ${store.root}.\n`,
  );
  return 0;
}

/**
 * Requires the store lock. Returns the report of the skills step, which runs only on an install:
 * without one, AlignFirst manages no skill. A failed skill removal keeps the store, so that a retry
 * of `uninstall` finds the skills again.
 */
function removeAll(ctx: CommandContext, store: Store): SkillsReport | undefined {
  // First: an invalid settings file fails before any removal.
  updateSettingsFile(
    ctx.home,
    (settings) => Object.hasOwn(settings, "preferInstalled") && delete settings.preferInstalled,
  );
  const skills =
    readInstall(store) === undefined ? undefined : runSkillsStep(() => removeManagedSkills(ctx));
  if (skills === undefined || skills.failures.length === 0) removeStore(store);
  return skills;
}

function removeStore(store: Store): void {
  const entry = readInstallRecord(store)?.pathEntry;
  if (entry !== undefined) unlinkLauncher(entry, store.launcher);
  rmSync(store.root, { recursive: true, force: true });
}
