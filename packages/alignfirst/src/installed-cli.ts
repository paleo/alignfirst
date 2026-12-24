import type { InstalledCliInvocation } from "@alignfirst/workspace";
import { fileURLToPath } from "node:url";

import type { CommandContext } from "./context.js";

/** The running release, for the child processes of the CLI: they respawn it, never a package runner. */
export function installedCliInvocation(ctx: CommandContext): InstalledCliInvocation {
  return (
    ctx.workspaceInvocation ?? {
      executable: process.execPath,
      entryPoint: fileURLToPath(new URL("../bin/alignfirst.mjs", import.meta.url)),
    }
  );
}
