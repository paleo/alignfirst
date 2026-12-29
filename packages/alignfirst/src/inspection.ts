import { renderCommand } from "@alignfirst/docmap/invocation";

import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import { optionalRepositoryId } from "./git.js";
import { readInstall, storeOf } from "./install/store.js";
import {
  callerInvocation,
  COMMAND_SKILLS,
  findInstalledSkill,
  type InstalledSkill,
  MANAGED_SKILLS,
  missingCommandSkills,
  OPTIONAL_SKILLS,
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
  otherReleaseReason,
  type SkillsManagement,
  skillsManagementOf,
  unmanagedReason,
} from "./skills/management.js";
import { isSkillCurrent, isSkillLinked } from "./skills/operations.js";
import { shippedSkillVersion } from "./skills/shipped.js";

const PASEO_SKILL = "paseo-alignfirst-workspace";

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
    const cause = errorMessage(error)
      .trim()
      .replaceAll(/\s*\n\s*/g, " ");
    return { level: "error", text: `${cause}; ${skipped} skipped` };
  }
  return { level: "info", text: `not a repository; ${skipped} skipped` };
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
  if (management.state === "managed") {
    const otherRelease = otherReleaseReason(ctx);
    // Another release writes the skills: this one has no text to compare them with, and no fix.
    if (otherRelease !== undefined)
      return [
        { level: "info", text: `managed by another release: ${otherRelease}` },
        ...inspectSkillRoots(ctx, hasInstall, false),
      ];
    return [
      { level: "ok", text: `managed by AlignFirst in ${canonicalSkillsRoot(ctx.home)}` },
      ...inspectManagedSkills(ctx),
    ];
  }
  return [
    describeUnmanaged(ctx, management),
    ...inspectSkillRoots(ctx, hasInstall, management.state !== "conflict"),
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
  const directories = installed.length === 0 ? [] : resolveClaudeDirectories(ctx);
  return [
    ...OPTIONAL_SKILLS.map((name) => describeManagedSkill(ctx, name)),
    ...describeManagedCommandSkills(ctx, installed),
    ...directories.map((directory) => describeClaudeDirectory(ctx, directory, installed)),
  ];
}

function describeManagedSkill(ctx: CommandContext, name: string): InspectionLine {
  const installed = findInstalledSkill([canonicalSkillsRoot(ctx.home)], name);
  if (installed === undefined) return { level: "info", text: `${name} none` };
  const version = installed.version ?? "unknown";
  if (isSkillCurrent(ctx.home, name))
    return { level: "ok", text: `${name} ${version} (${installed.root})` };
  return {
    level: "warn",
    text: `${name} ${version} differs from this release; update: ${ctx.form} skills update`,
  };
}

function describeManagedCommandSkills(
  ctx: CommandContext,
  installed: readonly string[],
): InspectionLine[] {
  const install = `install: ${ctx.form} skills install`;
  const commands = COMMAND_SKILLS.filter((name) => installed.includes(name));
  if (commands.length === 0)
    return [{ level: "warn", text: `no command skill installed; ${install}` }];
  return [
    ...commands.map((name) => describeManagedSkill(ctx, name)),
    ...missingCommandSkills(installed).map(
      (name): InspectionLine => ({ level: "warn", text: `${name} missing; ${install}` }),
    ),
  ];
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
  advisesUpdate = true,
): InspectionLine[] {
  const roots = resolveSkillRoots(ctx);
  const update = advisesUpdate
    ? renderCommand(skillsCommand(callerInvocation(ctx)), SKILLS_UPDATE_ARGS)
    : undefined;
  const alignfirst = findInstalledSkill(roots, "alignfirst");
  const alignfirstLine: InspectionLine =
    alignfirst === undefined
      ? { level: "info", text: "alignfirst none" }
      : describeInstalledSkill("alignfirst", alignfirst, update);
  const commands = COMMAND_SKILLS.flatMap((name) => {
    const installed = findInstalledSkill(roots, name);
    return installed === undefined ? [] : [{ name, installed }];
  });
  // The Paseo skill calls no command of the CLI.
  const callers = [alignfirst, ...commands.map(({ installed }) => installed)];
  return [
    alignfirstLine,
    describeOptionalSkill(PASEO_SKILL, findInstalledSkill(roots, PASEO_SKILL)),
    ...describeCommandSkills(commands, update),
    ...(hasInstall ? [] : inspectSkillsInstall(ctx, callers)),
  ];
}

interface CommandSkill {
  name: string;
  installed: InstalledSkill;
}

function describeCommandSkills(
  commands: readonly CommandSkill[],
  update?: string,
): InspectionLine[] {
  if (commands.length === 0) return [{ level: "ok", text: "no command skill installed" }];
  return [
    ...commands.map(({ name, installed }) => describeInstalledSkill(name, installed, update)),
    ...missingCommandSkills(commands.map(({ name }) => name)).map(
      (name): InspectionLine => ({ level: "warn", text: `${name} missing` }),
    ),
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

/** A skill is judged against its own shipped source: the majors of two skills are unrelated. */
function describeInstalledSkill(
  name: string,
  installed: InstalledSkill,
  update?: string,
): InspectionLine {
  const version = installed.version ?? "unknown";
  const major = majorOf(installed.version);
  const shippedMajor = majorOf(shippedSkillVersion(name));
  if (shippedMajor !== undefined && (major === undefined || major < shippedMajor))
    return {
      level: "warn",
      text: `${name} ${version} predates v${shippedMajor}${update === undefined ? "" : `; update: ${update}`}`,
    };
  return { level: "ok", text: `${name} ${version} (${installed.root})` };
}

function majorOf(version: string | undefined): number | undefined {
  if (version === undefined) return;
  const match = /^(\d+)\./.exec(version);
  return match === null ? undefined : Number(match[1]);
}
