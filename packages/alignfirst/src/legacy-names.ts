// compat(aligndev): remove in v1
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ASSISTANT_HARNESS_VARIABLE,
  LEGACY_ASSISTANT_HARNESS_VARIABLE,
} from "./assistant/harness-variables.js";
import type { CommandContext } from "./context.js";
import { isPlainObject } from "./json-shape.js";
import { LEGACY_SESSIONS_DIR, SESSIONS_DIR } from "./plans/session-dirs.js";
import { layoutOf, registryPath, separateSessionTree } from "./project-layout.js";
import { LEGACY_SETTINGS_FILE, loadAssistantSettings } from "./settings.js";
import { ASSISTANT_SKILL, findInstalledSkill, resolveSkillRoots } from "./skills.js";

export const UPGRADE_TOPIC = "upgrade";

const LEGACY_STORE_FILE = "aligndev.store.sqlite";
const LEGACY_SKILL = "aligndev";

/** A name of AlignDev still in use on the machine or in the project. */
export type LegacyNameSignal =
  | { kind: "settingsFile"; path: string; inUse: boolean }
  | { kind: "store"; path: string }
  | { kind: "registryEntry"; key: string; names: string[] }
  | { kind: "harnessVariable" }
  | { kind: "skill"; root: string }
  | { kind: "sessionDirs"; count: number };

/**
 * Never fails as a whole: a part that cannot be read drops only its own signals. Prints no
 * deprecation warning for the old settings file.
 */
export function detectLegacyNames(ctx: CommandContext): LegacyNameSignal[] {
  return [
    ...detectSettingsFile(ctx),
    ...detectStore(ctx),
    ...detectRegistryEntries(ctx),
    ...detectHarnessVariable(ctx),
    ...detectSkill(ctx),
    ...detectSessionDirs(ctx),
  ];
}

export function describeLegacyName(signal: LegacyNameSignal): string {
  switch (signal.kind) {
    case "settingsFile":
      return signal.inUse
        ? `${signal.path} in use, deprecated`
        : `${signal.path} ignored: settings.json defines code or project, or is invalid`;
    case "store":
      return `${signal.path} unused, to delete`;
    case "registryEntry":
      return `registry entry ${signal.key} holds ${signal.names.join(" and ")}`;
    case "harnessVariable":
      return `${LEGACY_ASSISTANT_HARNESS_VARIABLE} set, renamed ${ASSISTANT_HARNESS_VARIABLE}`;
    case "skill":
      return `skill ${LEGACY_SKILL} in ${signal.root}, replaced by ${ASSISTANT_SKILL}`;
    case "sessionDirs":
      return `${signal.count} ${LEGACY_SESSIONS_DIR} director${signal.count === 1 ? "y" : "ies"} in the work files, renamed ${SESSIONS_DIR}`;
  }
}

export function upgradeCommand(form: string): string {
  return `${form} setup guide ${UPGRADE_TOPIC}`;
}

function detectSettingsFile(ctx: CommandContext): LegacyNameSignal[] {
  const path = join(ctx.alignfirstHome.path, LEGACY_SETTINGS_FILE);
  if (!existsSync(path)) return [];
  return [{ kind: "settingsFile", path, inUse: loadAssistantSettings(ctx).legacy }];
}

function detectStore(ctx: CommandContext): LegacyNameSignal[] {
  const path = join(ctx.alignfirstHome.path, LEGACY_STORE_FILE);
  return existsSync(path) ? [{ kind: "store", path }] : [];
}

/** Read directly: the layout renames these keys in memory. */
function detectRegistryEntries(ctx: CommandContext): LegacyNameSignal[] {
  const path = registryPath(ctx.alignfirstHome);
  if (!existsSync(path)) return [];
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    // The Companion item reports an unreadable registry.
    return [];
  }
  if (!isPlainObject(value) || !isPlainObject(value.projects)) return [];
  return Object.entries(value.projects).flatMap(([key, entry]): LegacyNameSignal[] => {
    const names = legacyEntryKeys(entry);
    return names.length === 0 ? [] : [{ kind: "registryEntry", key, names }];
  });
}

function legacyEntryKeys(entry: unknown): string[] {
  if (!isPlainObject(entry)) return [];
  return [
    ...(Object.hasOwn(entry, "aligndev") ? ["aligndev"] : []),
    ...(isPlainObject(entry.items) && Object.hasOwn(entry.items, LEGACY_SESSIONS_DIR)
      ? [`items.${LEGACY_SESSIONS_DIR}`]
      : []),
  ];
}

function detectHarnessVariable(ctx: CommandContext): LegacyNameSignal[] {
  const value = ctx.env[LEGACY_ASSISTANT_HARNESS_VARIABLE];
  return value === undefined || value === "" ? [] : [{ kind: "harnessVariable" }];
}

function detectSkill(ctx: CommandContext): LegacyNameSignal[] {
  const installed = findInstalledSkill(resolveSkillRoots(ctx), LEGACY_SKILL);
  return installed === undefined ? [] : [{ kind: "skill", root: installed.root }];
}

/** At the root and in the live tickets of the work files and of a separate session tree. */
function detectSessionDirs(ctx: CommandContext): LegacyNameSignal[] {
  let count: number;
  try {
    const layout = layoutOf(ctx);
    const roots = [layout.locations[".plans"].path, separateSessionTree(layout)];
    count = roots.filter((root) => root !== undefined).flatMap(legacySessionDirs).length;
  } catch {
    // The other sections report a layout or work files that cannot be read.
    return [];
  }
  return count === 0 ? [] : [{ kind: "sessionDirs", count }];
}

function legacySessionDirs(root: string): string[] {
  const parents = [root, ...liveTicketDirs(root)];
  return parents
    .map((parent) => join(parent, LEGACY_SESSIONS_DIR))
    .filter((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true);
}

/** `_archives`, the session directories and hidden entries such as `.git` are no tickets. */
function liveTicketDirs(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !/^[_.]/.test(entry.name))
    .map((entry) => join(root, entry.name));
}
