import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage, isNodeError } from "../errors.js";
import { isPlainObject } from "../json-shape.js";
import { MANAGED_SKILLS, SKILLS_SOURCE } from "../skills.js";

// compat(aligndev): remove in v1
const LEGACY_SKILL = "aligndev";

/** The global lock of `npx skills`. AlignFirst reads it, and never writes it. */
export interface NpxSkillsLock {
  path: string;
  /** The keys of its `skills` object that name a managed skill, whatever their source. */
  managedEntries: string[];
  /** What `npx skills remove` must remove to end a conflict. */
  removalTargets: string[];
}

export function readNpxSkillsLock(ctx: Pick<CommandContext, "home" | "env">): NpxSkillsLock {
  const path = lockPath(ctx);
  const skills = readDocument(path)?.skills;
  if (!isPlainObject(skills)) return { path, managedEntries: [], removalTargets: [] };
  const managedEntries = Object.keys(skills).filter((name) => MANAGED_SKILLS.includes(name));
  return { path, managedEntries, removalTargets: removalTargetsOf(skills, managedEntries) };
}

function removalTargetsOf(skills: Record<string, unknown>, managedEntries: string[]): string[] {
  if (managedEntries.length === 0) return [];
  const uncovered = managedEntries.filter((name) => !isAlignFirstSource(skills[name]));
  const sourceWide = uncovered.length < managedEntries.length;
  const targets = sourceWide ? [SKILLS_SOURCE, ...uncovered] : uncovered;
  if (
    Object.hasOwn(skills, LEGACY_SKILL) &&
    !(sourceWide && isAlignFirstSource(skills[LEGACY_SKILL]))
  )
    targets.push(LEGACY_SKILL);
  return targets;
}

function isAlignFirstSource(entry: unknown): boolean {
  return isPlainObject(entry) && entry.source === SKILLS_SOURCE;
}

function lockPath({ home, env }: Pick<CommandContext, "home" | "env">): string {
  const state = env.XDG_STATE_HOME;
  return state !== undefined && state !== ""
    ? join(state, "skills", ".skill-lock.json")
    : join(home, ".agents", ".skill-lock.json");
}

/** Only a missing file counts as absent: an unreadable lock may track the skills. */
function readDocument(path: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw new CliError(`Error: cannot read the npx skills lock ${path}: ${errorMessage(error)}`);
  }
  if (isPlainObject(value)) return value;
  throw new CliError(`Error: the npx skills lock ${path} holds no JSON object.`);
}
