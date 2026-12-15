import { rmSync } from "node:fs";

import { toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { unlinkLauncher } from "../install/launcher.js";
import { readInstallRecord, type Store, storeOf, withStoreLock } from "../install/store.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { updateSettingsFile } from "../settings-write.js";
import { removeManagedSkills } from "../skills/operations.js";
import type { SkillsReport } from "../skills/report.js";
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
  const skills = await withStoreLock(store, () => removeAll(ctx, store)).catch((error: unknown) => {
    throw toPrefixedCliError(error);
  });
  writeSkillsStep(ctx, skills);
  ctx.stdout.write(`Uninstalled the CLI: ${store.root} is removed.\n`);
  return 0;
}

/** Requires the store lock. Returns the report of the skills step. */
function removeAll(ctx: CommandContext, store: Store): SkillsReport {
  // First: an invalid settings file fails before any removal.
  updateSettingsFile(
    ctx.home,
    (settings) => Object.hasOwn(settings, "preferInstalled") && delete settings.preferInstalled,
  );
  const skills = runSkillsStep(() => removeManagedSkills(ctx));
  removeStore(store);
  return skills;
}

function removeStore(store: Store): void {
  const entry = readInstallRecord(store)?.pathEntry;
  if (entry !== undefined) unlinkLauncher(entry, store.launcher);
  rmSync(store.root, { recursive: true, force: true });
}
