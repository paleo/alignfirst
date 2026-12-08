import { rmSync } from "node:fs";

import { toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { unlinkLauncher } from "../install/launcher.js";
import { readInstallRecord, type Store, storeOf, withStoreLock } from "../install/store.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { updateSettingsFile } from "../settings-write.js";

/**
 * Removes `preferInstalled`, the `PATH` entry and the store, under the store lock, which serializes
 * the settings changes with `install`. It may run from a release it deletes: once the store is
 * gone, it loads no other module.
 */
export async function runUninstall(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} uninstall\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const store = storeOf(ctx.home);
  try {
    await withStoreLock(store, () => {
      // First: an invalid settings file fails before any removal.
      updateSettingsFile(
        ctx.home,
        (settings) => Object.hasOwn(settings, "preferInstalled") && delete settings.preferInstalled,
      );
      removeStore(store);
    });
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
