import { renderCommand } from "@alignfirst/docmap/invocation";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomically } from "../atomic-write.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { isPlainObject } from "../json-shape.js";
import { callerInvocation, MANAGED_SKILLS, skillsCommand } from "../skills.js";

const ALIGNFIRST_SOURCE = "paleo/alignfirst";
const MAX_EDITABLE_VERSION = 3;

/** The global lock of `npx skills`. */
export interface NpxSkillsLock {
  path: string;
  /** Present when the file is a readable JSON object. */
  document?: Record<string, unknown>;
  /** The keys of its `skills` object that name a managed skill installed from AlignFirst. */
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

function readDocument(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isPlainObject(value) ? value : undefined;
  } catch {
    return;
  }
}

function listManagedEntries(document: Record<string, unknown> | undefined): string[] {
  const skills = document?.skills;
  if (!isPlainObject(skills)) return [];
  return Object.entries(skills)
    .filter(
      ([name, entry]) =>
        MANAGED_SKILLS.includes(name) && isPlainObject(entry) && entry.source === ALIGNFIRST_SOURCE,
    )
    .map(([name]) => name);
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
 * Deletes the entries among `names` and keeps every other entry and key, with its value and order.
 * Writes nothing when there is none. Returns the removed names.
 */
export function removeLockEntries(lock: NpxSkillsLock, names: readonly string[]): string[] {
  const entries = entriesAmong(lock, names);
  const skills = lock.document?.skills;
  if (entries.length === 0 || !isPlainObject(skills)) return [];
  for (const name of entries) delete skills[name];
  writeFileAtomically(lock.path, `${JSON.stringify(lock.document, undefined, 2)}\n`);
  return entries;
}

function entriesAmong(lock: NpxSkillsLock, names: readonly string[]): string[] {
  return lock.managedEntries.filter((name) => names.includes(name));
}
