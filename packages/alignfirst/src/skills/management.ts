import { renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { readDefaultVersion, storeOf } from "../install/store.js";
import { settingsFilePath, settingsOf } from "../settings.js";
import { callerInvocation, OPTIONAL_SKILLS, skillsCommand } from "../skills.js";
import { listRemovableEntries, type NpxSkillsLock, readNpxSkillsLock } from "./npx-skills-lock.js";

/** Who manages the skills. Every skill flow obeys it. */
export type SkillsManagement =
  | { state: "managed" }
  | { state: "disabled"; settingsPath: string }
  | { state: "conflict"; lock: NpxSkillsLock };

export type UnmanagedState = Exclude<SkillsManagement, { state: "managed" }>;

/**
 * Fails on an invalid `manageSkills`: it never counts as `true`. The settings load has already
 * printed its diagnostic.
 */
export function skillsManagementOf(ctx: CommandContext): SkillsManagement {
  const settings = settingsOf(ctx);
  if (settings.ignored.some(({ property }) => property === "manageSkills"))
    throw new CliError("Error: manageSkills is invalid, so AlignFirst leaves the skills alone.");
  if (settings.manageSkills === false) return { state: "disabled", settingsPath: settings.path };
  const lock = readNpxSkillsLock(ctx);
  return lock.managedEntries.length > 0 ? { state: "conflict", lock } : { state: "managed" };
}

/**
 * The skills follow the release of a global `alignfirst` call: `cliVersion`, else the default
 * release. Returns why the running release must not write them.
 */
export function otherReleaseReason(ctx: CommandContext): string | undefined {
  const pin = settingsOf(ctx).cliVersion;
  const selected = pin ?? readDefaultVersion(storeOf(ctx.home));
  if (selected === undefined || selected === ctx.version) return;
  return pin === undefined
    ? `the default release is ${selected}, not ${ctx.version}`
    : `cliVersion ${pin} selects another release than ${ctx.version}`;
}

/** Why AlignFirst leaves the skills alone. */
export function unmanagedReason(management: UnmanagedState): string {
  return management.state === "disabled"
    ? `manageSkills is false in ${management.settingsPath}`
    : `the npx skills lock ${management.lock.path} tracks AlignFirst skills`;
}

/**
 * The two ways out of a conflict, with the exact commands. AlignFirst never writes the lock:
 * `npx skills` removes what it tracks, then AlignFirst installs it again, with the skills that the
 * command in conflict was installing.
 */
export function describeConflict(
  ctx: CommandContext,
  lock: NpxSkillsLock,
  requested: readonly string[] = [],
): string {
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    "--yes",
    ...listRemovableEntries(lock),
  ]);
  const installs = renderInstalls(ctx, [...lock.managedEntries, ...requested]);
  return (
    `${lock.path} tracks ${lock.managedEntries.join(", ")}, so npx skills updates them. ` +
    `Choose one: run \`${remove}\`, then ${installs}, to let AlignFirst manage ` +
    `them; or set manageSkills: false in ${settingsFilePath(ctx.home)} to keep npx skills.`
  );
}

/** The default set when `names` holds a skill of it, and the optional skills among `names`. */
function renderInstalls(ctx: CommandContext, names: readonly string[]): string {
  const optional = OPTIONAL_SKILLS.filter((name) => names.includes(name));
  const commands: string[] = [];
  if (names.some((name) => !OPTIONAL_SKILLS.includes(name)))
    commands.push(`${ctx.form} skills install`);
  if (optional.length > 0) commands.push(`${ctx.form} skills install ${optional.join(" ")}`);
  return commands.map((command) => `\`${command}\``).join(" and ");
}
