import type { CommandContext } from "../context.js";

const SKILL_CHANGES = ["installed", "updated", "removed"] as const;
const LINK_CHANGES = ["created", "removed"] as const;

/** What a skill operation did, and what it skipped. */
export interface SkillsReport {
  skills: SkillOutcome[];
  linkDirectories: LinkDirectoryOutcome[];
  /** The skills to remove that were not installed. */
  notInstalled: string[];
  /** The directories that refused the write. */
  failures: Failure[];
  /** Printed on stderr, each as a `Warning:` line. */
  warnings: string[];
  /** Why the whole operation was skipped, for a state or an option. */
  skippedReason?: string;
}

export interface SkillOutcome {
  name: string;
  outcome: "installed" | "updated" | "unchanged" | "removed";
}

export interface LinkDirectoryOutcome {
  path: string;
  links: LinkOutcome[];
}

export interface LinkOutcome {
  name: string;
  /** `deleted` replaced a folder or a file, which is named in the report. */
  outcome: "created" | "deleted" | "unchanged" | "removed";
}

export interface Failure {
  path: string;
  reason: string;
}

export interface SkillsReportOptions {
  showRestartReminder?: boolean;
}

export function emptyReport(): SkillsReport {
  return { skills: [], linkDirectories: [], notInstalled: [], failures: [], warnings: [] };
}

export function skippedReport(reason: string, warnings: readonly string[] = []): SkillsReport {
  return { ...emptyReport(), skippedReason: reason, warnings: [...warnings] };
}

/** The report on stdout, then its warnings on stderr. */
export function writeSkillsReport(
  ctx: CommandContext,
  report: SkillsReport,
  options: SkillsReportOptions = {},
): void {
  ctx.stdout.write(`${renderReport(report, options).join("\n")}\n`);
  for (const warning of report.warnings) ctx.stderr.write(`Warning: ${warning}\n`);
}

/** What changed or failed; the unchanged skills are only counted. */
function renderReport(
  report: SkillsReport,
  { showRestartReminder = true }: SkillsReportOptions,
): string[] {
  if (report.skippedReason !== undefined) return [`Skills skipped: ${report.skippedReason}.`];
  const lines = [
    ...renderSkills(report.skills),
    ...report.linkDirectories.flatMap(renderLinks),
    ...renderNotInstalled(report.notInstalled),
    ...renderFailures(report.failures),
    ...(showRestartReminder && hasChanges(report)
      ? ["Restart the running agents to load the changes."]
      : []),
  ];
  return lines.length === 0 ? ["Skills: none."] : lines;
}

function renderSkills(skills: SkillOutcome[]): string[] {
  if (skills.length === 0) return [];
  const parts = SKILL_CHANGES.flatMap((change) => {
    const names = skills.filter(({ outcome }) => outcome === change).map(({ name }) => name);
    return names.length === 0 ? [] : [`${names.length} ${change} (${names.join(", ")})`];
  });
  const unchanged = skills.filter(({ outcome }) => outcome === "unchanged").length;
  if (unchanged > 0) parts.push(`${unchanged} up to date`);
  return [`Skills: ${parts.join(", ")}.`];
}

/** Counts for the usual changes, names for the deleted folders. */
function renderLinks({ path, links }: LinkDirectoryOutcome): string[] {
  const parts = LINK_CHANGES.flatMap((change) => {
    const count = links.filter(({ outcome }) => outcome === change).length;
    return count === 0 ? [] : [`${count} ${change}`];
  });
  const deleted = links.filter(({ outcome }) => outcome === "deleted").map(({ name }) => name);
  if (deleted.length > 0) parts.push(`deleted the folder ${deleted.join(", ")}`);
  return parts.length === 0 ? [] : [`Links in ${path}: ${parts.join(", ")}.`];
}

function renderNotInstalled(names: string[]): string[] {
  return names.length === 0 ? [] : [`Not installed: ${names.join(", ")}.`];
}

function renderFailures(failures: Failure[]): string[] {
  if (failures.length === 0) return [];
  return ["Failed:", ...failures.map(({ path, reason }) => `- ${path}: ${reason}`)];
}

function hasChanges(report: SkillsReport): boolean {
  return (
    report.skills.some(({ outcome }) => outcome !== "unchanged") ||
    report.linkDirectories.some(({ links }) => links.some(({ outcome }) => outcome !== "unchanged"))
  );
}
