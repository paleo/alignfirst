import { createCommand, renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { isExecutable } from "../install/launcher.js";
import { hasRelease, readDefaultVersion, readInstall, storeOf } from "../install/store.js";
import { invalidSettingsFile, settingsFilePath, settingsOf } from "../settings.js";
import { callerInvocation, DEFAULT_SKILLS, OPTIONAL_SKILLS, skillsCommand } from "../skills.js";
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
  const summary = `${lock.path} tracks ${lock.managedEntries.join(", ")}, so npx skills updates them.`;
  const settingsProblem = invalidSettingsFile(ctx);
  if (settingsProblem !== undefined)
    return [
      summary,
      `Leave the skills in place: ${settingsProblem}.`,
      `Repair the settings (see \`${ctx.form} setup guide settings\`), then rerun the diagnostic.`,
    ].join("\n");
  const keep = `To keep npx skills, set "manageSkills": false in ${settingsFilePath(ctx.home)}.`;
  const otherRelease = otherReleaseReason(ctx);
  const launcher = otherRelease === undefined ? migrationLauncher(ctx) : undefined;
  if (launcher === undefined) {
    const reason = otherRelease ?? "the installed launcher cannot reliably run this release";
    return [
      summary,
      `Leave the skills in place: ${reason}.`,
      "After fixing the launcher or release selection, run `alignfirst doctor` outside a project.",
      keep,
    ].join("\n");
  }
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    "--yes",
    ...lock.removalTargets,
  ]);
  const install = renderInstall(launcher, [...lock.managedEntries, ...requested]);
  return [
    summary,
    'Before removal, enable lock updates in npx skills (set "lockfile": true if disabled).',
    "To switch to AlignFirst, remove the listed skills by name, regardless of source, then reinstall:",
    `    ${remove}`,
    `    ${install}`,
    keep,
  ].join("\n");
}

/** The selected release is already checked; the launcher must also be able to start it directly. */
function migrationLauncher(ctx: CommandContext): string | undefined {
  const store = storeOf(ctx.home);
  const install = readInstall(store);
  if (
    install?.defaultVersion !== ctx.version ||
    !hasRelease(store, ctx.version) ||
    !isExecutable(install.record.runtime.path) ||
    !isExecutable(store.launcher)
  )
    return;
  return store.launcher;
}

function renderInstall(launcher: string, names: readonly string[]): string {
  const args = ["skills", "install"];
  const optional = OPTIONAL_SKILLS.filter((name) => names.includes(name));
  if (optional.length > 0 && names.some((name) => DEFAULT_SKILLS.includes(name)))
    args.push("--commands");
  for (const name of optional) args.push("--skill", name);
  return renderCommand(createCommand(launcher), args);
}
