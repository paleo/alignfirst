import { createCommand, renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { accountHomes, accountPins } from "../install/account-homes.js";
import { readDefaultVersion, readInstall, storeOf } from "../install/store.js";
import { invalidSettingsFile, peekManageSkills, settingsFilePath } from "../settings.js";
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
 * The account has one set of skills: `manageSkills: false` in any of its AlignFirst homes holds.
 * Fails on an invalid value, which never counts as `true`.
 */
export function skillsManagementOf(ctx: CommandContext): SkillsManagement {
  const settings = accountHomes(ctx).map((alignfirstHome) => ({
    path: settingsFilePath(alignfirstHome),
    manageSkills: peekManageSkills(alignfirstHome),
  }));
  const disabling = settings.find(({ manageSkills }) => manageSkills === false);
  if (disabling !== undefined) return { state: "disabled", settingsPath: disabling.path };
  const lock = readNpxSkillsLock(ctx);
  if (lock.managedEntries.length > 0) return { state: "conflict", lock };
  const unknown = settings.find(({ manageSkills }) => manageSkills === undefined);
  if (unknown === undefined) return { state: "managed" };
  throw new CliError(
    `Error: manageSkills is invalid or unreadable in ${unknown.path}, so AlignFirst leaves the ` +
      "skills alone.",
  );
}

/**
 * The skills follow the `cliVersion` of the AlignFirst homes of the account, else the default
 * release. Returns why the running release must not write them.
 */
export function otherReleaseReason(ctx: CommandContext): string | undefined {
  const pins = accountPins(ctx);
  const other = pins.find(({ version }) => version !== ctx.version);
  if (other !== undefined)
    return `cliVersion ${other.version} in ${other.path} selects another release than ${ctx.version}`;
  if (pins.length > 0) return;
  const selected = readDefaultVersion(storeOf(ctx.home));
  if (selected === undefined || selected === ctx.version) return;
  return `the default release is ${selected}, not ${ctx.version}`;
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
