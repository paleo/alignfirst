import { existsSync } from "node:fs";

import { renderCommand } from "@alignfirst/docmap/invocation";

import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import { optionalRepositoryId } from "./git.js";
import { readInstall, storeOf } from "./install/store.js";
import {
  type NestedCompanionDir,
  nestedCompanionDirs,
  registryPath,
  sharedCompanionDirs,
  strayRegistryKeys,
} from "./project-layout.js";
import {
  ASSISTANT_SKILL,
  COMMAND_SKILLS,
  callerInvocation,
  DISPATCHER_SKILL,
  findInstalledSkill,
  type InstalledSkill,
  MANAGED_SKILLS,
  resolveSkillRoots,
  SKILLS_UPDATE_ARGS,
  skillsCommand,
} from "./skills.js";
import {
  type ClaudeDirectory,
  canonicalSkillsRoot,
  isSkillInstalled,
  resolveClaudeDirectories,
} from "./skills/locations.js";
import {
  describeConflict,
  type SkillsManagement,
  skillsManagementOf,
  unmanagedReason,
} from "./skills/management.js";
import { isSkillCurrent, isSkillLinked } from "./skills/operations.js";

const PASEO_SKILL = "paseo-alignfirst-workspace";
/** Reported without a judgement outside the management of AlignFirst. */
const OPTIONAL_ROOT_SKILLS = [ASSISTANT_SKILL, DISPATCHER_SKILL, PASEO_SKILL];
const COMMAND_SKILL_NAMES: readonly string[] = COMMAND_SKILLS;
/** The managed skills outside the command set, in the order of the report. */
const OTHER_SKILLS = ["alignfirst", ...OPTIONAL_ROOT_SKILLS];

export interface InspectionLine {
  level: "ok" | "info" | "warn" | "error";
  text: string;
}

/**
 * The `Git` line that stands for the whole project scope outside a Git repository, or when the
 * detection fails; `undefined` inside a repository.
 */
export function inspectMissingRepository(
  ctx: CommandContext,
  skipped: string,
): InspectionLine | undefined {
  try {
    if (optionalRepositoryId(ctx.cwd) !== undefined) return;
  } catch (error) {
    // The cause of a Git failure follows its first line.
    return {
      level: "error",
      text: errorMessage(error)
        .trim()
        .replaceAll(/\s*\n\s*/g, " "),
    };
  }
  return { level: "info", text: `not a repository; ${skipped} skipped` };
}

/** Throws on an invalid registry. */
export function inspectCompanionRegistry(ctx: CommandContext): InspectionLine[] {
  const path = registryPath(ctx.home);
  return [
    { level: "ok", text: `${existsSync(path) ? "valid" : "absent"} (${path})` },
    ...strayRegistryKeys(ctx.home).map(describeStrayKey),
    ...sharedCompanionDirs(ctx.home).map(describeSharedDir),
    ...nestedCompanionDirs(ctx.home).map(describeNestedDir),
  ];
}

function describeStrayKey(key: string): InspectionLine {
  return { level: "warn", text: `key ${key} names no git main worktree (ignored)` };
}

function describeSharedDir({ dir, keys }: { dir: string; keys: string[] }): InspectionLine {
  return { level: "warn", text: `keys ${keys.join(", ")} share the companion directory ${dir}` };
}

function describeNestedDir({ dir, keys, outerDir, outerKeys }: NestedCompanionDir): InspectionLine {
  return {
    level: "warn",
    text:
      `companion directory ${dir} (${keys.join(", ")}) is inside ` +
      `${outerDir} (${outerKeys.join(", ")})`,
  };
}

/**
 * Without a CLI install, AlignFirst manages no skill: the skills of every root are checked. With
 * one, a state line comes first; in the `managed` state, the canonical folders are compared with
 * the shipped text and every Claude directory is checked for its links.
 */
export function inspectGlobalSkills(ctx: CommandContext): InspectionLine[] {
  const hasInstall = readInstall(storeOf(ctx.home)) !== undefined;
  if (!hasInstall) return inspectSkillRoots(ctx, hasInstall);
  const management = readManagement(ctx);
  if (management.state === "managed")
    return [
      { level: "ok", text: `managed by AlignFirst in ${canonicalSkillsRoot(ctx.home)}` },
      ...inspectManagedSkills(ctx),
    ];
  return [
    describeUnmanaged(ctx, management),
    ...inspectSkillRoots(ctx, hasInstall, management.state === "conflict"),
  ];
}

type InspectedManagement = SkillsManagement | { state: "invalid"; diagnostic: string };

function readManagement(ctx: CommandContext): InspectedManagement {
  try {
    return skillsManagementOf(ctx);
  } catch (error) {
    return { state: "invalid", diagnostic: errorMessage(error).replace(/^Error: /, "") };
  }
}

function describeUnmanaged(
  ctx: CommandContext,
  management: Exclude<InspectedManagement, { state: "managed" }>,
): InspectionLine {
  if (management.state === "invalid") return { level: "warn", text: management.diagnostic };
  if (management.state === "conflict")
    return { level: "warn", text: describeConflict(ctx, management.lock) };
  return { level: "info", text: `not managed by AlignFirst: ${unmanagedReason(management)}` };
}

/**
 * The canonical folders and the links, which AlignFirst manages. Without a command skill, such as
 * after an upgrade from a release that did not manage them, asks for their install.
 */
function inspectManagedSkills(ctx: CommandContext): InspectionLine[] {
  const installed = MANAGED_SKILLS.filter((name) => isSkillInstalled(ctx.home, name));
  const commandsInstalled = installed.some((name) => COMMAND_SKILL_NAMES.includes(name));
  const describe = (name: string) => describeManagedSkill(ctx, name);
  const commandLines: InspectionLine[] = commandsInstalled
    ? COMMAND_SKILL_NAMES.map(describe)
    : [
        {
          level: "warn",
          text: `no command skill installed; install: ${ctx.form} skills install`,
        },
      ];
  const directories = installed.length === 0 ? [] : resolveClaudeDirectories(ctx);
  return [
    ...OTHER_SKILLS.map(describe),
    ...commandLines,
    ...directories.map((directory) => describeClaudeDirectory(ctx, directory, installed)),
  ];
}

/** A command skill is described only once one of them is installed: it is then expected. */
function describeManagedSkill(ctx: CommandContext, name: string): InspectionLine {
  const installed = findInstalledSkill([canonicalSkillsRoot(ctx.home)], name);
  if (installed === undefined) return describeAbsentSkill(ctx, name);
  const version = installed.version ?? "unknown";
  if (isSkillCurrent(ctx.home, name))
    return { level: "ok", text: `${name} ${version} (${installed.root})` };
  return {
    level: "warn",
    text: `${name} ${version} differs from this release; update: ${ctx.form} skills update`,
  };
}

function describeAbsentSkill(ctx: CommandContext, name: string): InspectionLine {
  if (!COMMAND_SKILL_NAMES.includes(name)) return { level: "info", text: `${name} none` };
  return { level: "warn", text: `${name} missing; install: ${ctx.form} skills install` };
}

function describeClaudeDirectory(
  ctx: CommandContext,
  { path, sources }: ClaudeDirectory,
  installed: readonly string[],
): InspectionLine {
  const unlinked = installed.filter((name) => !isSkillLinked(path, ctx.home, name));
  const directory = `${path} (${sources.join(", ")})`;
  if (unlinked.length === 0) return { level: "ok", text: `${directory} links the skills` };
  return {
    level: "warn",
    text: `${directory} lacks the link of ${unlinked.join(", ")}; repair: ${ctx.form} skills update`,
  };
}

/** The skills of every root, without the management of AlignFirst. */
function inspectSkillRoots(
  ctx: CommandContext,
  hasInstall: boolean,
  hasConflict = false,
): InspectionLine[] {
  const roots = resolveSkillRoots(ctx);
  const update = hasConflict
    ? undefined
    : renderCommand(skillsCommand(callerInvocation(ctx)), SKILLS_UPDATE_ARGS);
  const alignfirst = findInstalledSkill(roots, "alignfirst");
  const alignfirstLine: InspectionLine =
    alignfirst === undefined
      ? { level: "info", text: "alignfirst none" }
      : describeInstalledSkill("alignfirst", alignfirst, update);
  const optional = OPTIONAL_ROOT_SKILLS.map((name) => ({
    name,
    installed: findInstalledSkill(roots, name),
  }));
  const optionalLines = optional.map(({ name, installed }) =>
    describeOptionalSkill(name, installed),
  );
  const commands = COMMAND_SKILLS.map((name) => ({
    name,
    installed: findInstalledSkill(roots, name),
  }));
  const install = hasInstall
    ? []
    : inspectSkillsInstall(ctx, [
        alignfirst,
        // The Paseo skill calls no command of the CLI.
        ...optional.filter(({ name }) => name !== PASEO_SKILL).map(({ installed }) => installed),
        ...commands.map(({ installed }) => installed),
      ]);
  if (commands.every(({ installed }) => installed === undefined))
    return [
      alignfirstLine,
      ...optionalLines,
      { level: "ok", text: "no command skill installed" },
      ...install,
    ];
  return [
    alignfirstLine,
    ...optionalLines,
    ...commands.map((command) => describeCommandSkill(command, update)),
    ...install,
  ];
}

/** A runner-free skill calls the installed CLI, which is absent. */
function inspectSkillsInstall(
  ctx: CommandContext,
  skills: (InstalledSkill | undefined)[],
): InspectionLine[] {
  if (!skills.some((skill) => skill?.runnerFree === true)) return [];
  return [
    {
      level: "warn",
      text: `the skills call the installed CLI, which is absent; install it: ${ctx.runnerForm} install`,
    },
  ];
}

/** A skill that nothing expects: reported, absent or installed, without a judgement. */
function describeOptionalSkill(
  name: string,
  installed: InstalledSkill | undefined,
): InspectionLine {
  if (installed === undefined) return { level: "info", text: `${name} none` };
  return { level: "info", text: `${name} ${installed.version ?? "unknown"} (${installed.root})` };
}

interface CommandSkill {
  name: string;
  installed: InstalledSkill | undefined;
}

function describeCommandSkill({ name, installed }: CommandSkill, update?: string): InspectionLine {
  if (installed === undefined) return { level: "warn", text: `${name} missing` };
  return describeInstalledSkill(name, installed, update);
}

function describeInstalledSkill(
  name: string,
  installed: InstalledSkill,
  update?: string,
): InspectionLine {
  const version = installed.version ?? "unknown";
  const major = majorOf(installed.version);
  if (major === undefined || major < 5)
    return {
      level: "warn",
      text: `${name} ${version} predates v5${update === undefined ? "" : `; update: ${update}`}`,
    };
  return { level: "ok", text: `${name} ${version} (${installed.root})` };
}

function majorOf(version: string | undefined): number | undefined {
  if (version === undefined) return;
  const match = /^(\d+)\./.exec(version);
  return match === null ? undefined : Number(match[1]);
}
