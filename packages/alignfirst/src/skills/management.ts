import { createCommand, renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { readDefaultVersion, readInstall, storeOf } from "../install/store.js";
import { invalidSettingsFile, settingsFilePath, settingsOf } from "../settings.js";
import {
  callerInvocation,
  COMMAND_SKILLS,
  OPTIONAL_SKILLS,
  SKILLS_SOURCE,
  skillsCommand,
} from "../skills.js";
import { type NpxSkillsLock, readNpxSkillsLock } from "./npx-skills-lock.js";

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

export function describeConflict(
  ctx: CommandContext,
  lock: NpxSkillsLock,
  requested: readonly string[] = [],
): string {
  const blocker = migrationBlocker(ctx);
  const migration =
    blocker === undefined
      ? ["To let AlignFirst manage them, run:", ...migrationCommands(ctx, lock, requested)]
      : [`AlignFirst cannot take them over yet: ${blocker}`];
  return [
    `${lock.path} tracks ${lock.managedEntries.join(", ")}, so npx skills updates them.`,
    ...migration,
    `To keep npx skills, set "manageSkills": false in ${settingsFilePath(ctx.alignfirstHome)}.`,
  ].join("\n");
}

/** Why the reinstall would fail once the skills are removed, with the fix. */
function migrationBlocker(ctx: CommandContext): string | undefined {
  const settingsProblem = invalidSettingsFile(ctx);
  if (settingsProblem !== undefined)
    return `${settingsProblem}. Repair it first; see \`${ctx.form} setup guide settings\`.`;
  if (readInstall(storeOf(ctx.home)) === undefined)
    return `the CLI is not installed. Run \`${ctx.runnerForm} install\` first.`;
  const otherRelease = otherReleaseReason(ctx);
  if (otherRelease === undefined) return;
  return `${otherRelease}. Run \`alignfirst doctor\` outside a project.`;
}

function migrationCommands(
  ctx: CommandContext,
  lock: NpxSkillsLock,
  requested: readonly string[],
): string[] {
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    "--yes",
    SKILLS_SOURCE,
  ]);
  return [remove, renderInstall([...lock.managedEntries, ...requested])].map(
    (command) => `    ${command}`,
  );
}

function renderInstall(names: readonly string[]): string {
  const args = ["skills", "install"];
  const optional = OPTIONAL_SKILLS.filter((name) => names.includes(name));
  if (optional.length > 0 && names.some((name) => COMMAND_SKILLS.includes(name)))
    args.push("--commands");
  for (const name of optional) args.push("--skill", name);
  return renderCommand(createCommand("alignfirst"), args);
}
