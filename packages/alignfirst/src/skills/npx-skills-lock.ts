import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage, isNodeError } from "../errors.js";
import { isPlainObject } from "../json-shape.js";
import { MANAGED_SKILLS, RETIRED_SKILLS } from "../skills.js";

/** The global lock of `npx skills`. AlignFirst reads it, and never writes it. */
export interface NpxSkillsLock {
  path: string;
  /** The keys of its `skills` object that name a managed or a retired skill, whatever their source. */
  managedEntries: string[];
}

export function readNpxSkillsLock(ctx: Pick<CommandContext, "home" | "env">): NpxSkillsLock {
  const path = lockPath(ctx);
  const skills = readDocument(path)?.skills;
  if (!isPlainObject(skills)) return { path, managedEntries: [] };
  return {
    path,
    managedEntries: Object.keys(skills).filter(
      (name) => MANAGED_SKILLS.includes(name) || RETIRED_SKILLS.includes(name),
    ),
  };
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
