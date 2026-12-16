import { parseArgs } from "node:util";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { requireInstall, storeOf, withStoreLock } from "../install/store.js";
import { parseCommandArgs } from "../parse-args.js";
import {
  ASSISTANT_SKILL,
  COMMAND_SKILLS,
  DEFAULT_SKILLS,
  DISPATCHER_SKILL,
  MANAGED_SKILLS,
  OPTIONAL_SKILLS,
} from "../skills.js";
import { describeConflict, otherReleaseReason, skillsManagementOf } from "../skills/management.js";
import { applySkills, refreshSkills, removeSkills } from "../skills/operations.js";
import { type SkillsReport, writeSkillsReport } from "../skills/report.js";

export async function runSkills(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = renderUsage(ctx);
  const [command, ...rest] = args;
  switch (command) {
    case "install":
      return runSkillsInstall(ctx, rest, usage);
    case "update":
      return runSkillsUpdate(ctx, rest, usage);
    case "remove":
      return runSkillsRemove(ctx, rest, usage);
    case undefined:
    case "--help":
    case "-h":
      ctx.stdout.write(usage);
      return 0;
    default:
      throw new CliError(`Error: unknown skills command "${command}".\n\n${usage}`);
  }
}

function renderUsage(ctx: CommandContext): string {
  return `Usage:
  ${ctx.form} skills install [--commands] [--skill <name>]... [<name>...]
  ${ctx.form} skills update
  ${ctx.form} skills remove <name>... | --all

install  Installs the named skills, or the command set without a name, then updates every
         installed skill. --commands takes no argument and installs the same command set
         as a bare ${ctx.form} skills install.
         Use --skill <name> once per skill, or pass names as positional arguments.
update   Rewrites the installed skills from the text shipped in the running CLI, and repairs
         their links. It installs no skill, fetches nothing, and leaves the CLI release unchanged.
remove   Removes the named skills, or every installed one with --all, and their links.

To install the command set and both optional skills:
  ${ctx.form} skills install --commands --skill alignfirst --skill paseo-alignfirst-workspace

The skills are written to ~/.agents/skills, in the variant that calls \`alignfirst\`, and linked
into each Claude directory.

Default skills:
  ${COMMAND_SKILLS.join(", ")},
  ${ASSISTANT_SKILL}, ${DISPATCHER_SKILL}
Optional skills:
  ${OPTIONAL_SKILLS.join(", ")}
`;
}

async function runSkillsInstall(
  ctx: CommandContext,
  args: string[],
  usage: string,
): Promise<number> {
  const { names, commands, help } = parseSkillsArgs(args, usage, "install");
  if (help) return writeUsage(ctx, usage);
  assertManagedNames(names);
  const selected = [
    ...new Set(commands || names.length === 0 ? [...DEFAULT_SKILLS, ...names] : names),
  ];
  return runUnderLock(ctx, { requiresInstall: true }, () => {
    assertManaging(ctx, selected);
    assertSelectedRelease(ctx);
    return applySkills(ctx, selected);
  });
}

/** The skills follow the release that a global call runs. */
function assertSelectedRelease(ctx: CommandContext): void {
  const reason = otherReleaseReason(ctx);
  if (reason === undefined) return;
  throw new CliError(
    `Error: alignfirst ${ctx.version} leaves the skills alone: ${reason}. ` +
      "Run the command through the installed CLI: `alignfirst skills install`.",
  );
}

async function runSkillsUpdate(
  ctx: CommandContext,
  args: string[],
  usage: string,
): Promise<number> {
  const parsed = parseSkillsArgs(args, usage, "update");
  if (parsed.help) return writeUsage(ctx, usage);
  if (parsed.names.length > 0)
    throw new CliError(`Unexpected argument: ${parsed.names[0]}\n\n${usage}`);
  return runUnderLock(ctx, { requiresInstall: true }, () => refreshSkills(ctx, []));
}

async function runSkillsRemove(
  ctx: CommandContext,
  args: string[],
  usage: string,
): Promise<number> {
  const parsed = parseSkillsArgs(args, usage, "remove");
  if (parsed.help) return writeUsage(ctx, usage);
  if (parsed.all === parsed.names.length > 0)
    throw new CliError(`Error: name the skills to remove, or pass --all.\n\n${usage}`);
  assertManagedNames(parsed.names);
  return runUnderLock(ctx, { requiresInstall: false }, () => {
    assertManaging(ctx);
    return removeSkills(ctx, parsed.all ? undefined : parsed.names);
  });
}

interface SkillsArgs {
  names: string[];
  all: boolean;
  commands: boolean;
  help: boolean;
}

function parseSkillsArgs(
  args: string[],
  usage: string,
  command: "install" | "update" | "remove",
): SkillsArgs {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        help: { type: "boolean", short: "h", default: false },
        all: { type: "boolean" },
        commands: { type: "boolean" },
        skill: { type: "string", multiple: true },
      },
      strict: true,
      allowPositionals: true,
    } as const),
  );
  if (command !== "remove" && values.all === true)
    throw new CliError(`Unexpected option: --all\n\n${usage}`);
  if (command !== "install" && values.commands === true)
    throw new CliError(`Unexpected option: --commands\n\n${usage}`);
  if (command !== "install" && values.skill !== undefined)
    throw new CliError(`Unexpected option: --skill\n\n${usage}`);
  return {
    names: [...positionals, ...(values.skill ?? [])],
    all: values.all ?? false,
    commands: values.commands ?? false,
    help: values.help,
  };
}

function writeUsage(ctx: CommandContext, usage: string): number {
  ctx.stdout.write(usage);
  return 0;
}

function assertManagedNames(names: string[]): void {
  const unknown = names.find((name) => !MANAGED_SKILLS.includes(name));
  if (unknown === undefined) return;
  throw new CliError(
    `Error: "${unknown}" is no skill of AlignFirst. The skills: ${MANAGED_SKILLS.join(", ")}.`,
  );
}

/**
 * Runs `operation` under the store lock, prints its report, and fails when a directory refused the
 * write.
 */
async function runUnderLock(
  ctx: CommandContext,
  { requiresInstall }: { requiresInstall: boolean },
  operation: () => SkillsReport,
): Promise<number> {
  let report: SkillsReport;
  try {
    const store = storeOf(ctx.home);
    report = await withStoreLock(store, () => {
      // Under the lock: a concurrent `uninstall` may have removed the CLI.
      if (requiresInstall) requireInstall(store, ctx.runnerForm);
      return operation();
    });
  } catch (error) {
    throw toPrefixedCliError(error);
  }
  writeSkillsReport(ctx, report);
  if (report.failures.length === 0) return 0;
  ctx.stderr.write("Error: some skill directories refused the write. See Failed in the report.\n");
  return 1;
}

/**
 * `install` and `remove` fail in the `disabled` and `conflict` states. `requested` holds the
 * skills that `install` was installing.
 */
function assertManaging(ctx: CommandContext, requested: readonly string[] = []): void {
  const management = skillsManagementOf(ctx);
  if (management.state === "managed") return;
  if (management.state === "conflict")
    throw new CliError(`Error: ${describeConflict(ctx, management.lock, requested)}`);
  throw new CliError(
    `Error: manageSkills is false in ${management.settingsPath}: another tool manages the ` +
      "skills. Remove the setting to let AlignFirst manage them.",
  );
}
