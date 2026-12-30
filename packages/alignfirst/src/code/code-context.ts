import { realpathSync } from "node:fs";

import { type ConfigReport, readConfigReport } from "../commands/config.js";
import type { CommandContext } from "../context.js";
import { resolveProjectConfig } from "../project-config.js";
import { layoutOf } from "../project-layout.js";
import type { Memory } from "../store/memory.js";
import { readMachineId } from "./machine-id.js";
import type { ExecutableModelResolver, ModelLists } from "./model-resolution.js";
import type { QuotaReader } from "./quota.js";
import type { RunRole } from "./run-role.js";

// The dependencies of `code` that tests replace.
export interface CodeOverrides {
  modelResolver?: ExecutableModelResolver;
  modelLists?: ModelLists;
  quotaReader?: QuotaReader;
}

export interface RoleContext extends CommandContext {
  // The group's role: `code` reads and writes agent runs, `assistant` assistant runs.
  role: RunRole;
}

export interface CodeContext extends RoleContext {
  modelResolver: ExecutableModelResolver;
  modelLists: ModelLists;
  memory: Memory;
  quotaReader: QuotaReader;
}

// Where the working directory's session files and work files live.
export interface SessionTree {
  // Real path of the working directory, the base of the printed paths.
  cwd: string;
  // The `.plans`-shaped directory holding the `_sessions/` session directories.
  sessionsDir: string;
  machineId: string;
}

// The ticket, catch-up and context functions read the project configuration from the context.
export function readReport(ctx: CommandContext): ConfigReport {
  ctx.projectConfig = resolveProjectConfig(layoutOf(ctx));
  return readConfigReport(ctx);
}

export function sessionTreeOf(report: ConfigReport, ctx: CommandContext): SessionTree {
  return {
    cwd: realpathSync(ctx.cwd),
    sessionsDir: report.locations._sessions.path,
    machineId: readMachineId(ctx.alignfirstHome),
  };
}

export function describeRole(role: RunRole): string {
  return role === "agent" ? "a coding-agent run" : "an AlignFirst Assistant run";
}
