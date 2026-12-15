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
import { COMMAND_SKILLS, MANAGED_SKILLS } from "../skills.js";
import {
  type ClaudeDirectory,
  canonicalSkillDir,
  geminiSkillsDir,
  isSkillInstalled,
  resolveClaudeDirectories,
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
  type ClaudeDirectoryOutcome,
  emptyReport,
  type LinkOutcome,
  type SkillsReport,
  type SkippedItem,
  skippedReport,
} from "./report.js";
import { renderShippedSkill } from "./shipped.js";

const SKILL_FILE = "SKILL.md";
const COMMAND_SKILL_NAMES: readonly string[] = COMMAND_SKILLS;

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
  if (!COMMAND_SKILL_NAMES.some((name) => isSkillInstalled(ctx.home, name)))
    report.warnings.push(
      `no command skill is installed. Install them: \`${ctx.form} skills install\`, or set ` +
        `manageSkills: false in ${settingsFilePath(ctx.home)} to keep them out.`,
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
 * Writes the named and the installed managed skills from the text shipped in this release, then
 * links every installed one into each Claude directory. Requires the store lock.
 */
export function applySkills(ctx: CommandContext, names: readonly string[]): SkillsReport {
  const report = emptyReport();
  const targets = MANAGED_SKILLS.filter(
    (name) => names.includes(name) || isSkillInstalled(ctx.home, name),
  );
  for (const name of targets) writeSkill(ctx.home, name, report);
  const installed = MANAGED_SKILLS.filter((name) => isSkillInstalled(ctx.home, name));
  for (const directory of resolveClaudeDirectories(ctx))
    report.claudeDirectories.push(linkDirectory(ctx.home, directory, installed, report));
  report.skipped.push(...listUntouched(ctx, targets, installed));
  return report;
}

function writeSkill(home: string, name: string, report: SkillsReport): void {
  const path = canonicalSkillDir(home, name);
  const content = renderShippedSkill(name);
  if (holdsExactly(path, content)) {
    report.skills.push({ name, path, outcome: "unchanged" });
    return;
  }
  const installed = isSkillInstalled(home, name);
  try {
    replaceFolder(path, content);
  } catch (error) {
    recordFailure(report, path, error);
    return;
  }
  report.skills.push({ name, path, outcome: installed ? "updated" : "installed" });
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
function recordFailure(report: SkillsReport, item: string, error: unknown): void {
  if (!isNodeError(error)) throw error;
  report.failures.push({ item, reason: error.message });
}

function linkDirectory(
  home: string,
  directory: ClaudeDirectory,
  names: readonly string[],
  report: SkillsReport,
): ClaudeDirectoryOutcome {
  const outcome: ClaudeDirectoryOutcome = { ...directory, links: [] };
  try {
    const skillsDir = join(directory.path, "skills");
    mkdirSync(skillsDir, { recursive: true });
    for (const name of names)
      outcome.links.push({ name, outcome: linkSkill(home, skillsDir, name) });
  } catch (error) {
    recordFailure(report, directory.path, error);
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

/** The managed skills that are neither installed nor named, each with its reason. */
function listUntouched(
  ctx: CommandContext,
  targets: readonly string[],
  installed: readonly string[],
): SkippedItem[] {
  const usesCommands = installed.some((name) => COMMAND_SKILL_NAMES.includes(name));
  return MANAGED_SKILLS.filter((name) => !targets.includes(name)).map((name) => ({
    item: name,
    reason:
      usesCommands && COMMAND_SKILL_NAMES.includes(name)
        ? `missing, install it with \`${ctx.form} skills install\``
        : "not installed",
  }));
}

/**
 * The skills step of `uninstall`: removes every installed managed skill in the `managed` state
 * only. Requires the store lock.
 */
export function removeManagedSkills(ctx: CommandContext): SkillsReport {
  const management = skillsManagementOf(ctx);
  if (management.state !== "managed")
    return skippedReport(`${unmanagedReason(management)}, so the skills stay`);
  return removeSkills(ctx);
}

/**
 * Removes each installed skill among `names`, or every installed managed one without names: its
 * links in the Claude directories and in the Gemini directory of `npx skills`, then its canonical
 * folder. Requires the store lock.
 */
export function removeSkills(ctx: CommandContext, names?: readonly string[]): SkillsReport {
  const report = emptyReport();
  const installed = (names ?? MANAGED_SKILLS).filter((name) => isSkillInstalled(ctx.home, name));
  for (const name of names ?? [])
    if (!installed.includes(name)) report.skipped.push({ item: name, reason: "not installed" });
  for (const directory of resolveClaudeDirectories(ctx)) {
    const skillsDir = join(directory.path, "skills");
    report.claudeDirectories.push(unlinkSkills(ctx.home, directory, skillsDir, installed, report));
  }
  const geminiDir = geminiSkillsDir(ctx.home);
  const gemini = { path: geminiDir, sources: ["left by npx skills"] };
  const geminiOutcome = unlinkSkills(ctx.home, gemini, geminiDir, installed, report);
  if (geminiOutcome.links.length > 0) report.claudeDirectories.push(geminiOutcome);
  for (const name of installed) removeFolder(canonicalSkillDir(ctx.home, name), name, report);
  return report;
}

/** Removes only the symlinks that resolve to the canonical folders. */
function unlinkSkills(
  home: string,
  directory: ClaudeDirectory,
  skillsDir: string,
  names: readonly string[],
  report: SkillsReport,
): ClaudeDirectoryOutcome {
  const outcome: ClaudeDirectoryOutcome = { ...directory, links: [] };
  try {
    for (const name of names) {
      if (removeLink(join(skillsDir, name), canonicalSkillDir(home, name)))
        outcome.links.push({ name, outcome: "removed" });
    }
  } catch (error) {
    recordFailure(report, directory.path, error);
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
  report.skills.push({ name, path, outcome: "removed" });
}
