import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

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
  if (management.state !== "managed") return unmanagedReport(ctx, management);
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
export function unmanagedReport(ctx: CommandContext, management: UnmanagedState): SkillsReport {
  const reason = unmanagedReason(management);
  if (management.state === "disabled") return skippedReport(reason);
  return skippedReport(reason, [describeConflict(ctx, management.lock)]);
}

/**
 * Writes the named and the installed managed skills from the text shipped in this release, then
 * links every installed one into each Claude directory. Requires the store lock; leaves the
 * `npx skills` lock alone.
 */
export function applySkills(ctx: CommandContext, names: readonly string[]): SkillsReport {
  const report = emptyReport();
  recoverInterruptedSwaps(ctx.home, report);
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

/**
 * Completes a folder swap that a stopped process left halfway: restores the old folder when the new
 * one is missing, else deletes it. Runs first in each mutation, once its checks allowed it.
 */
function recoverInterruptedSwaps(home: string, report: SkillsReport): void {
  for (const name of MANAGED_SKILLS) {
    const path = canonicalSkillDir(home, name);
    const previous = siblingPath(path, "previous");
    try {
      if (!isPathHeld(previous)) continue;
      if (isPathHeld(path)) rmSync(previous, { recursive: true, force: true });
      else renameSync(previous, path);
    } catch (error) {
      recordFailure(report, previous, error);
    }
  }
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

/** Installed, or left aside by an interrupted swap that the next mutation restores. */
export function isSkillPresent(home: string, name: string): boolean {
  const path = canonicalSkillDir(home, name);
  return isSkillInstalled(home, name) || isPathHeld(siblingPath(path, "previous"));
}

/** The canonical folder holds exactly the shipped files. */
export function isSkillCurrent(home: string, name: string): boolean {
  return holdsExactly(canonicalSkillDir(home, name), renderShippedSkill(name));
}

/** The canonical folder holds the shipped files, and every Claude directory links to it. */
export function isSkillInPlace(ctx: CommandContext, name: string): boolean {
  return (
    isSkillCurrent(ctx.home, name) &&
    resolveClaudeDirectories(ctx).every(({ path }) => isSkillLinked(path, ctx.home, name))
  );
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

/**
 * Stages the new folder beside the old one, then swaps them. The old folder is deleted only once
 * the new one is published, and comes back when the publication fails.
 */
function replaceFolder(path: string, content: string): void {
  const staged = siblingPath(path, "staged");
  const previous = siblingPath(path, "previous");
  for (const leftover of [staged, previous]) rmSync(leftover, { recursive: true, force: true });
  try {
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, SKILL_FILE), content);
    const held = isPathHeld(path);
    if (held) renameSync(path, previous);
    try {
      renameSync(staged, path);
    } catch (error) {
      if (held) renameSync(previous, path);
      throw error;
    }
    rmSync(previous, { recursive: true, force: true });
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

/** A fixed name, which the store lock serializes, so that a later run finds a leftover. */
function siblingPath(path: string, role: string): string {
  return join(dirname(path), `.${basename(path)}.${role}`);
}

/** Only a missing path counts as absent: an unreadable directory may hold it. */
function isPathHeld(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return false;
    throw error;
  }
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
  const outcome = replacementOutcome(link);
  if (outcome !== "created") rmSync(link, { recursive: true, force: true });
  symlinkSync(relative(realpathSync(skillsDir), realpathSync(target)), link);
  return outcome;
}

function replacementOutcome(path: string): LinkOutcome["outcome"] {
  try {
    return lstatSync(path).isSymbolicLink() ? "relinked" : "deleted";
  } catch {
    return "created";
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
 * only. Requires the store lock; leaves the `npx skills` lock alone.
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
 * folder. Requires the store lock; leaves the `npx skills` lock alone.
 */
export function removeSkills(ctx: CommandContext, names?: readonly string[]): SkillsReport {
  const report = emptyReport();
  recoverInterruptedSwaps(ctx.home, report);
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
  // A retry finds a link only while its target exists.
  if (report.failures.length > 0)
    for (const name of installed) report.skipped.push({ item: name, reason: "kept, see Failed" });
  else for (const name of installed) removeFolder(canonicalSkillDir(ctx.home, name), name, report);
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
