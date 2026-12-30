import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

import type { CommandContext } from "../context.js";
import { isNodeError } from "../errors.js";
import { COMMAND_SKILLS, MANAGED_SKILLS, RETIRED_SKILLS } from "../skills.js";
import {
  canonicalSkillDir,
  geminiSkillsDir,
  isSkillInstalled,
  type LinkedNativeDirectory,
  resolveLinkedNativeDirectories,
} from "./locations.js";
import { settingsFilePath } from "../settings.js";
import {
  describeConflict,
  otherReleaseReason,
  skillsManagementOf,
  type UnmanagedState,
  unmanagedReason,
} from "./management.js";
import {
  type LinkDirectoryOutcome,
  emptyReport,
  type LinkOutcome,
  type SkillsReport,
  skippedReport,
} from "./report.js";
import { renderShippedSkill } from "./shipped.js";

const SKILL_FILE = "SKILL.md";

/**
 * The shared behavior of `skills update` and of the skills step of `install`: applies the skills
 * in the `managed` state, from the release that a global call runs, only. Without a command skill,
 * warns with the command to install them. Requires the store lock.
 */
export function refreshSkills(ctx: CommandContext, names: readonly string[]): SkillsReport {
  const management = skillsManagementOf(ctx);
  if (management.state !== "managed") return unmanagedReport(ctx, management, names);
  const otherRelease = otherReleaseReason(ctx);
  if (otherRelease !== undefined) return skippedReport(otherRelease);
  const report = applySkills(ctx, names);
  if (!COMMAND_SKILLS.some((name) => isSkillInstalled(ctx.home, name)))
    report.warnings.push(
      `no command skill is installed. Install them: \`${ctx.form} skills install\`, or set ` +
        `manageSkills: false in ${settingsFilePath(ctx.alignfirstHome)} to keep them out.`,
    );
  return report;
}

/** In the `disabled` and `conflict` states, the skills stay as they are; a conflict warns. */
function unmanagedReport(
  ctx: CommandContext,
  management: UnmanagedState,
  requested: readonly string[],
): SkillsReport {
  const reason = unmanagedReason(management);
  if (management.state === "disabled") return skippedReport(reason);
  return skippedReport(reason, [describeConflict(ctx, management.lock, requested)]);
}

/**
 * Writes the named and the installed managed skills from the text shipped in this release, removes
 * the retired ones, then links every installed one into each linked native directory. Requires the
 * store lock.
 */
export function applySkills(ctx: CommandContext, names: readonly string[]): SkillsReport {
  const report = emptyReport();
  const targets = MANAGED_SKILLS.filter(
    (name) => names.includes(name) || isSkillInstalled(ctx.home, name),
  );
  for (const name of targets) writeSkill(ctx.home, name, report);
  removeInstalledSkills(ctx, installedAmong(ctx.home, RETIRED_SKILLS), report);
  const installed = installedAmong(ctx.home, MANAGED_SKILLS);
  for (const directory of resolveLinkedNativeDirectories(ctx))
    report.linkDirectories.push(linkSkills(ctx.home, skillsDirOf(directory), installed, report));
  return report;
}

function installedAmong(home: string, names: readonly string[]): string[] {
  return names.filter((name) => isSkillInstalled(home, name));
}

function writeSkill(home: string, name: string, report: SkillsReport): void {
  const path = canonicalSkillDir(home, name);
  const content = renderShippedSkill(name);
  if (holdsExactly(path, content)) {
    report.skills.push({ name, outcome: "unchanged" });
    return;
  }
  const installed = isSkillInstalled(home, name);
  try {
    replaceFolder(path, content);
  } catch (error) {
    recordFailure(report, path, error);
    return;
  }
  report.skills.push({ name, outcome: installed ? "updated" : "installed" });
}

/** The canonical folder holds exactly the shipped files. */
export function isSkillCurrent(home: string, name: string): boolean {
  return holdsExactly(canonicalSkillDir(home, name), renderShippedSkill(name));
}

function holdsExactly(path: string, content: string): boolean {
  try {
    const entries = readdirSync(path);
    return (
      entries.length === 1 &&
      entries[0] === SKILL_FILE &&
      readFileSync(join(path, SKILL_FILE), "utf8") === content
    );
  } catch {
    return false;
  }
}

function replaceFolder(path: string, content: string): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, SKILL_FILE), content);
}

/** A file-system error fails one directory, not the operation. */
function recordFailure(report: SkillsReport, path: string, error: unknown): void {
  if (!isNodeError(error)) throw error;
  report.failures.push({ path, reason: error.message });
}

function skillsDirOf(directory: LinkedNativeDirectory): string {
  return join(directory.path, "skills");
}

function linkSkills(
  home: string,
  skillsDir: string,
  names: readonly string[],
  report: SkillsReport,
): LinkDirectoryOutcome {
  const outcome: LinkDirectoryOutcome = { path: skillsDir, links: [] };
  try {
    mkdirSync(skillsDir, { recursive: true });
    for (const name of names)
      outcome.links.push({ name, outcome: linkSkill(home, skillsDir, name) });
  } catch (error) {
    recordFailure(report, skillsDir, error);
  }
  return outcome;
}

/**
 * Keeps a path that already resolves to the canonical folder: it may be the canonical folder
 * itself, through a linked `skills` directory. Replaces anything else; the outcome tells whether
 * it deleted a folder or a file.
 */
function linkSkill(home: string, skillsDir: string, name: string): LinkOutcome["outcome"] {
  const link = join(skillsDir, name);
  const target = canonicalSkillDir(home, name);
  if (isSameRealPath(link, target)) return "unchanged";
  const outcome = isFolderOrFile(link) ? "deleted" : "created";
  rmSync(link, { recursive: true, force: true });
  symlinkSync(relative(realpathSync(skillsDir), realpathSync(target)), link);
  return outcome;
}

function isFolderOrFile(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The skill's path in the Claude directory resolves to its canonical folder. */
export function isSkillLinked(directory: string, home: string, name: string): boolean {
  return isSameRealPath(join(directory, "skills", name), canonicalSkillDir(home, name));
}

function isSameRealPath(path: string, other: string): boolean {
  try {
    return realpathSync(path) === realpathSync(other);
  } catch {
    return false;
  }
}

/**
 * The skills step of `uninstall`: removes every installed skill of AlignFirst in the `managed`
 * state only. Requires the store lock.
 */
export function removeManagedSkills(ctx: CommandContext): SkillsReport {
  const management = skillsManagementOf(ctx);
  if (management.state !== "managed")
    return skippedReport(`${unmanagedReason(management)}, so the skills stay`);
  return removeSkills(ctx);
}

/**
 * Removes each installed skill among `names`, or every installed managed or retired one without
 * names. Requires the store lock.
 */
export function removeSkills(ctx: CommandContext, names?: readonly string[]): SkillsReport {
  const report = emptyReport();
  const installed = installedAmong(ctx.home, names ?? [...MANAGED_SKILLS, ...RETIRED_SKILLS]);
  report.notInstalled.push(...(names ?? []).filter((name) => !installed.includes(name)));
  removeInstalledSkills(ctx, installed, report);
  return report;
}

/**
 * Removes the links of the installed skills `names` in the linked native directories and in the
 * Gemini directory of `npx skills`, then their canonical folders.
 */
function removeInstalledSkills(
  ctx: CommandContext,
  names: readonly string[],
  report: SkillsReport,
): void {
  if (names.length === 0) return;
  const linkedDirs = resolveLinkedNativeDirectories(ctx).map(skillsDirOf);
  for (const skillsDir of [...linkedDirs, geminiSkillsDir(ctx.home)])
    report.linkDirectories.push(unlinkSkills(ctx.home, skillsDir, names, report));
  for (const name of names) removeFolder(canonicalSkillDir(ctx.home, name), name, report);
}

/** Removes only the symlinks that resolve to the canonical folders. */
function unlinkSkills(
  home: string,
  skillsDir: string,
  names: readonly string[],
  report: SkillsReport,
): LinkDirectoryOutcome {
  const outcome: LinkDirectoryOutcome = { path: skillsDir, links: [] };
  try {
    for (const name of names) {
      if (removeLink(join(skillsDir, name), canonicalSkillDir(home, name)))
        outcome.links.push({ name, outcome: "removed" });
    }
  } catch (error) {
    recordFailure(report, skillsDir, error);
  }
  return outcome;
}

function removeLink(link: string, target: string): boolean {
  if (!isSymbolicLink(link) || !isSameRealPath(link, target)) return false;
  unlinkSync(link);
  return true;
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function removeFolder(path: string, name: string, report: SkillsReport): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    recordFailure(report, path, error);
    return;
  }
  report.skills.push({ name, outcome: "removed" });
}
