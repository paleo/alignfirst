import { parseArgs } from "node:util";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { requireInstall, storeOf, withStoreLock } from "../install/store.js";
import { parseCommandArgs } from "../parse-args.js";
import { DEFAULT_SKILLS, MANAGED_SKILLS, OPTIONAL_SKILLS } from "../skills.js";
import { isSkillInstalled } from "../skills/locations.js";
import {
  otherReleaseReason,
  type SkillsManagement,
  skillsManagementOf,
} from "../skills/management.js";
import {
  assertLockEditable,
  readNpxSkillsLock,
  removeLockEntries,
} from "../skills/npx-skills-lock.js";
import { applySkills, isSkillCurrent, refreshSkills, removeSkills } from "../skills/operations.js";
import { type LockOutcome, type SkillsReport, writeSkillsReport } from "../skills/report.js";

const HELP_WIDTH = 100;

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
  ${ctx.form} skills install [<name>...]
  ${ctx.form} skills update
  ${ctx.form} skills remove <name>... | --all

install  Installs the named skills, or the default set without a name, then updates every
         installed skill. Takes the skills over from npx skills.
update   Rewrites the installed skills from the text shipped in the running CLI, and repairs
         their links. It installs no skill, fetches nothing, and leaves the CLI release unchanged.
remove   Removes the named skills, or every installed one with --all, and their links.

The skills are written to ~/.agents/skills, in the variant that calls \`alignfirst\`, and linked
into each Claude directory.

Default skills:
${wrapNames(DEFAULT_SKILLS)}
Optional skills:
${wrapNames(OPTIONAL_SKILLS)}
`;
}

/** Indented lines within the 100-character width. */
function wrapNames(names: readonly string[]): string {
  const lines: string[] = [];
  for (const name of names) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + name.length + 2 < HELP_WIDTH)
      lines[lines.length - 1] = `${last}, ${name}`;
    else lines.push(`  ${name}`);
  }
  return lines.join(",\n");
}

async function runSkillsInstall(
  ctx: CommandContext,
  args: string[],
  usage: string,
): Promise<number> {
  const parsed = parseSkillsArgs(args, usage);
  if (parsed.help) return writeUsage(ctx, usage);
  assertManagedNames(parsed.names);
  return runUnderLock(ctx, { requiresInstall: true }, () => installSkills(ctx, parsed.names));
}

/**
 * Applies the skills, then takes over from `npx skills` the entries of the skills whose canonical
 * folder now holds the shipped text.
 */
function installSkills(ctx: CommandContext, names: string[]): SkillsReport {
  const management = assertManaging(skillsManagementOf(ctx));
  assertSelectedRelease(ctx);
  if (management.state === "conflict")
    assertLockEditable(ctx, management.lock, management.lock.managedEntries);
  const report = applySkills(ctx, names.length === 0 ? DEFAULT_SKILLS : names);
  if (management.state !== "conflict") return report;
  const migrated = management.lock.managedEntries.filter((name) => isSkillCurrent(ctx.home, name));
  return { ...report, lock: releaseLockEntries(ctx, migrated) };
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
  const parsed = parseSkillsArgs(args, usage);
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
  const parsed = parseSkillsArgs(args, usage, true);
  if (parsed.help) return writeUsage(ctx, usage);
  if (parsed.all === parsed.names.length > 0)
    throw new CliError(`Error: name the skills to remove, or pass --all.\n\n${usage}`);
  assertManagedNames(parsed.names);
  return runUnderLock(ctx, { requiresInstall: false }, () =>
    uninstallSkills(ctx, parsed.all ? undefined : parsed.names),
  );
}

/**
 * Removes the named skills, or every installed one without names, then the lock entries of the
 * removed ones.
 */
function uninstallSkills(ctx: CommandContext, names: string[] | undefined): SkillsReport {
  const management = assertManaging(skillsManagementOf(ctx));
  const selected = names ?? MANAGED_SKILLS.filter((name) => isSkillInstalled(ctx.home, name));
  const installed = selected.filter((name) => isSkillInstalled(ctx.home, name));
  if (management.state === "conflict") assertLockEditable(ctx, management.lock, installed);
  const report = removeSkills(ctx, selected);
  if (management.state !== "conflict") return report;
  const removed = installed.filter((name) => !isSkillInstalled(ctx.home, name));
  return { ...report, lock: releaseLockEntries(ctx, removed) };
}

interface SkillsArgs {
  names: string[];
  all: boolean;
  help: boolean;
}

/** Only `remove` accepts `--all`. */
function parseSkillsArgs(args: string[], usage: string, acceptsAll = false): SkillsArgs {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        help: { type: "boolean", short: "h", default: false },
        all: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: true,
    } as const),
  );
  if (values.all && !acceptsAll) throw new CliError(`Unexpected option: --all\n\n${usage}`);
  return { names: positionals, all: values.all, help: values.help };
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

/** `install` and `remove` fail in the `disabled` state. */
function assertManaging(
  management: SkillsManagement,
): Exclude<SkillsManagement, { state: "disabled" }> {
  if (management.state !== "disabled") return management;
  throw new CliError(
    `Error: manageSkills is false in ${management.settingsPath}: another tool manages the ` +
      "skills. Remove the setting to let AlignFirst manage them.",
  );
}

/**
 * Reads the lock again, since `npx skills` may have changed it meanwhile, checks its version, then
 * removes the entries among `names`.
 */
function releaseLockEntries(ctx: CommandContext, names: readonly string[]): LockOutcome {
  const lock = readNpxSkillsLock(ctx);
  assertLockEditable(ctx, lock, names);
  return { path: lock.path, removed: removeLockEntries(lock, names) };
}
