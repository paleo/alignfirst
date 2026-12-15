import { renderCommand } from "@alignfirst/docmap/invocation";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomically } from "../atomic-write.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage, isNodeError } from "../errors.js";
import { isPlainObject } from "../json-shape.js";
import { callerInvocation, MANAGED_SKILLS, skillsCommand } from "../skills.js";
import type { LockOutcome } from "./report.js";

const MAX_EDITABLE_VERSION = 3;
// compat(aligndev): remove in v1
const LEGACY_SKILL = "aligndev";

/** The global lock of `npx skills`. */
export interface NpxSkillsLock {
  path: string;
  /** Absent when the file does not exist. */
  document?: Record<string, unknown>;
  /** The keys of its `skills` object that name a managed skill, whatever their source. */
  managedEntries: string[];
}

export function readNpxSkillsLock(ctx: Pick<CommandContext, "home" | "env">): NpxSkillsLock {
  const path = lockPath(ctx);
  const document = readDocument(path);
  return { path, document, managedEntries: listManagedEntries(document) };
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

function listManagedEntries(document: Record<string, unknown> | undefined): string[] {
  const skills = document?.skills;
  if (!isPlainObject(skills)) return [];
  return Object.keys(skills).filter((name) => MANAGED_SKILLS.includes(name));
}

/**
 * Fails when the lock holds an entry among `names` and its version is one that AlignFirst does not
 * know: the error names the `npx skills` command to run first.
 */
export function assertLockEditable(
  ctx: CommandContext,
  lock: NpxSkillsLock,
  names: readonly string[],
): void {
  const entries = entriesAmong(lock, names);
  if (entries.length === 0 || isEditableVersion(lock.document?.version)) return;
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    ...entries,
    "--yes",
  ]);
  throw new CliError(
    `Error: AlignFirst cannot edit ${lock.path}, whose version it does not know. ` +
      `Run \`${remove}\` first, then run the command again.`,
  );
}

function isEditableVersion(version: unknown): boolean {
  return typeof version === "number" && version <= MAX_EDITABLE_VERSION;
}

/**
 * Reads the lock again, since `npx skills` may have changed it meanwhile, then deletes the entries
 * among `names` that still hold their value in `selected`: another tool may have replaced one.
 * Keeps every other entry and key, with its value and order. Writes nothing when there is none,
 * and writes through a symlinked lock.
 */
export function releaseLockEntries(
  ctx: CommandContext,
  selected: NpxSkillsLock,
  names: readonly string[],
): LockOutcome {
  const lock = readNpxSkillsLock(ctx);
  assertLockEditable(ctx, lock, names);
  const skills = lock.document?.skills;
  const selectedSkills = selected.document?.skills;
  const none = { path: lock.path, removed: [] };
  if (!isPlainObject(skills) || !isPlainObject(selectedSkills)) return none;
  const entries = entriesAmong(lock, names).filter(
    (name) => JSON.stringify(skills[name]) === JSON.stringify(selectedSkills[name]),
  );
  if (entries.length === 0) return none;
  for (const name of entries) delete skills[name];
  writeFileAtomically(realpathSync(lock.path), `${JSON.stringify(lock.document, undefined, 2)}\n`);
  return { path: lock.path, removed: entries };
}

function entriesAmong(lock: NpxSkillsLock, names: readonly string[]): string[] {
  return lock.managedEntries.filter((name) => names.includes(name));
}

/**
 * The warning of a lock that still tracks the former `aligndev` skill. AlignFirst leaves it to
 * `npx skills`, which also removes its copies for the other agents.
 */
export function legacySkillWarnings(ctx: CommandContext, lock: NpxSkillsLock): string[] {
  const skills = lock.document?.skills;
  if (!isPlainObject(skills) || !Object.hasOwn(skills, LEGACY_SKILL)) return [];
  const remove = renderCommand(skillsCommand(callerInvocation(ctx)), [
    "remove",
    "--global",
    LEGACY_SKILL,
    "--yes",
  ]);
  return [`${lock.path} still tracks the former ${LEGACY_SKILL} skill. Remove it: \`${remove}\`.`];
}
