import { existsSync, rmSync } from "node:fs";

import { toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { unlinkLauncher } from "../install/launcher.js";
import { readInstallRecord, type Store, storeOf, withStoreLock } from "../install/store.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { updateSettingsFile } from "../settings-write.js";

/**
 * Removes the `PATH` entry, the store and `preferInstalled`. It may run from a release it deletes:
 * once the store is gone, it loads no other module.
 */
export async function runUninstall(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} uninstall\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const store = storeOf(ctx.home);
  try {
    // First: an invalid settings file fails before any removal.
    updateSettingsFile(
      ctx.home,
      (settings) => Object.hasOwn(settings, "preferInstalled") && delete settings.preferInstalled,
    );
    if (existsSync(store.root)) await withStoreLock(store, () => removeStore(store));
  } catch (error) {
    throw toPrefixedCliError(error);
  }
  ctx.stdout.write(`Uninstalled the CLI: ${store.root} is removed.\n`);
  return 0;
}

function removeStore(store: Store): void {
  const entry = readInstallRecord(store)?.pathEntry;
  if (entry !== undefined) unlinkLauncher(entry, store.launcher);
  rmSync(store.root, { recursive: true, force: true });
}
