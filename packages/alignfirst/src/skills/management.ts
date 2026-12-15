import type { CommandContext } from "../context.js";
import { assertSettingValid, settingsOf } from "../settings.js";
import { type NpxSkillsLock, readNpxSkillsLock } from "./npx-skills-lock.js";

/** Who manages the skills. Every skill flow obeys it. */
export type SkillsManagement =
  | { state: "managed" }
  | { state: "disabled"; settingsPath: string }
  | { state: "conflict"; lock: NpxSkillsLock };

/** Fails on an invalid `manageSkills`: it never counts as `true`. */
export function skillsManagementOf(ctx: CommandContext): SkillsManagement {
  const settings = settingsOf(ctx);
  assertSettingValid(settings, "manageSkills");
  if (settings.manageSkills === false) return { state: "disabled", settingsPath: settings.path };
  const lock = readNpxSkillsLock(ctx);
  return lock.managedEntries.length > 0 ? { state: "conflict", lock } : { state: "managed" };
}
