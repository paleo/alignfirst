import { renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { readDefaultVersion, storeOf } from "../install/store.js";
import { settingsFilePath, settingsOf } from "../settings.js";
import {
  callerInvocation,
  DEFAULT_SKILLS,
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
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    "--yes",
    ...lock.removalTargets,
  ]);
  const install = renderInstall(ctx, [...lock.managedEntries, ...requested]);
  const lines = [
    `${lock.path} tracks ${lock.managedEntries.join(", ")}, so npx skills updates them.`,
  ];
  if (lock.removalTargets.includes(SKILLS_SOURCE))
    lines.push(
      `Removing ${SKILLS_SOURCE} removes every skill from that source, including ` +
        "alignfirst-openclaw-setup if installed. AlignFirst will not reinstall it.",
    );
  const named = lock.removalTargets.filter((name) => lock.managedEntries.includes(name));
  if (named.length > 0)
    lines.push(
      `The reinstall replaces these skills, even from other repositories: ${named.join(", ")}.`,
    );
  lines.push(
    "To switch to AlignFirst, run:",
    `    ${remove}`,
    `    ${install}`,
    `Otherwise, set "manageSkills": false in ${settingsFilePath(ctx.home)} to keep npx skills.`,
  );
  return lines.join("\n");
}

function renderInstall(ctx: CommandContext, names: readonly string[]): string {
  const args = [`${ctx.form} skills install`];
  const optional = OPTIONAL_SKILLS.filter((name) => names.includes(name));
  if (optional.length > 0 && names.some((name) => DEFAULT_SKILLS.includes(name)))
    args.push("--commands");
  for (const name of optional) args.push("--skill", name);
  return args.join(" ");
}
