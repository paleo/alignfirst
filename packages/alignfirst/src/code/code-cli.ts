import { toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { assistantSettingsOf } from "../settings.js";
import { createMemory, type Memory } from "../store/memory.js";
import { parseCodeArgs, type SessionArgs } from "./code-args.js";
import { resolveCodeConfig } from "./code-config.js";
import { type CodeContext, readReport } from "./code-context.js";
import { renderHelp, renderSubcommandHelp, renderUnresolvedHelp } from "./code-help.js";
import { showStatus } from "./code-status.js";
import { resolveEfforts } from "./efforts.js";
import { launchSession, type SupervisedLaunch } from "./launch.js";
import { createExecutableModelResolver, createModelLists } from "./model-resolution.js";
import { resolveModels } from "./models.js";
import { showModels } from "./models-cli.js";
import { readQuota } from "./quota.js";
import { showQuota } from "./quota-cli.js";
import type { RunRole } from "./run-role.js";

export function runCode(
  ctx: CommandContext,
  args: string[],
  role: RunRole = "agent",
): Promise<number> {
  return withCodeContext(ctx, role, (codeCtx) => runCodeCommand(codeCtx, args));
}

/** A run that the dispatcher supervisor starts: a turn of the dispatcher, or one of its assistants. */
export function runSupervisedAssistant(
  ctx: CommandContext,
  args: SessionArgs,
  supervised: SupervisedLaunch,
): Promise<number> {
  return withCodeContext(ctx, "assistant", (codeCtx) => launchSession(codeCtx, args, supervised));
}

async function withCodeContext(
  ctx: CommandContext,
  role: RunRole,
  action: (codeCtx: CodeContext) => Promise<number>,
): Promise<number> {
  const memory = createMemory(ctx.alignfirstHome);
  try {
    return await action(codeContextOf(ctx, memory, role));
  } catch (error) {
    throw toCliError(error);
  } finally {
    memory.close();
  }
}

function codeContextOf(ctx: CommandContext, memory: Memory, role: RunRole): CodeContext {
  const overrides = ctx.codeOverrides;
  return {
    ...ctx,
    role,
    modelResolver: overrides?.modelResolver ?? createExecutableModelResolver({}, { memory }),
    modelLists: overrides?.modelLists ?? createModelLists(memory),
    memory,
    quotaReader: overrides?.quotaReader ?? readQuota,
  };
}

async function runCodeCommand(ctx: CodeContext, tokens: string[]): Promise<number> {
  const command = parseCodeArgs(tokens, ctx.form, ctx.role);
  if (command.kind === "status") return showStatus(ctx, command.target, command.includeResult);
  if (command.kind === "help" && command.subcommand !== undefined) {
    ctx.stdout.write(renderSubcommandHelp(command.subcommand, ctx.form));
    return 0;
  }
  if (command.kind === "session") return await launchSession(ctx, command.args);
  const settings = assistantSettingsOf(ctx);
  if (command.kind === "help" && settings.invalidFile !== undefined) {
    ctx.stdout.write(renderUnresolvedHelp(settings.invalidFile, ctx.form));
    return 0;
  }
  if (command.kind === "models") return await showModels(ctx, settings, command);
  if (command.kind === "quota") return await showQuota(ctx, settings, command);
  const code = resolveCodeConfig(settings, ctx, {
    project: readReport(ctx).assistant,
    explicit: command.profile,
  });
  const efforts = resolveEfforts(code.harness, code.efforts);
  ctx.stdout.write(renderHelp(code, resolveModels(code), efforts, ctx));
  return 0;
}
