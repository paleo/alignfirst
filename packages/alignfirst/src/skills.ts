import {
  type Invocation,
  readLaunchEvidence,
  resolveInvocation,
} from "@alignfirst/docmap/invocation";

import type { CommandContext } from "./context.js";

export const COMMAND_SKILLS = [
  "alspec",
  "alplan",
  "al",
  "alcatchup",
  "alcatchupaad",
  "alcatchupspec",
  "almerge",
  "alreview",
  "aldescription",
] as const;

/** How this CLI was launched: the context's invocation, or one resolved from the process. */
export function callerInvocation(ctx: CommandContext): Invocation {
  return (
    ctx.invocation ??
    resolveInvocation(
      { packageName: "alignfirst", binaryName: "alignfirst" },
      { ...readLaunchEvidence(), env: ctx.env, cwd: ctx.cwd },
    )
  );
}
