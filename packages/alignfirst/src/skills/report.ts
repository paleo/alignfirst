import type { CommandContext } from "../context.js";
import { canonicalSkillsRoot } from "./locations.js";

const LINK_COUNTS = ["created", "unchanged", "removed"] as const;

/** What a skill operation did, and what it skipped. */
export interface SkillsReport {
  skills: SkillOutcome[];
  claudeDirectories: ClaudeDirectoryOutcome[];
  skipped: SkippedItem[];
  /** The directories that refused the write. */
  failures: SkippedItem[];
  /** Printed on stderr, each as a `Warning:` line. */
  warnings: string[];
  /** Why the whole operation was skipped, for a state or an option. */
  skippedReason?: string;
}

export interface SkillOutcome {
  name: string;
  /** The canonical folder. */
  path: string;
  outcome: "installed" | "updated" | "unchanged" | "removed";
}

export interface ClaudeDirectoryOutcome {
  path: string;
  /** What names the directory: `default`, `CLAUDE_CONFIG_DIR`, `profile <name>`. */
  sources: string[];
  links: LinkOutcome[];
}

export interface LinkOutcome {
  name: string;
  /** `deleted` replaced a folder or a file, which is named in the report. */
  outcome: "created" | "deleted" | "unchanged" | "removed";
}

export interface SkippedItem {
  item: string;
  reason: string;
}

export interface SkillsReportOptions {
  showRestartReminder?: boolean;
}

export function emptyReport(): SkillsReport {
  return { skills: [], claudeDirectories: [], skipped: [], failures: [], warnings: [] };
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
  ctx.stdout.write(`${renderReport(ctx.home, report, options).join("\n")}\n`);
  for (const warning of report.warnings) ctx.stderr.write(`Warning: ${warning}\n`);
}

function renderReport(
  home: string,
  report: SkillsReport,
  { showRestartReminder = true }: SkillsReportOptions,
): string[] {
  if (report.skippedReason !== undefined) return [`Skills skipped: ${report.skippedReason}.`];
  return [
    "Skills, default variant (it calls `alignfirst`):",
    ...renderSkills(report.skills),
    ...renderLinks(report.claudeDirectories),
    `Codex, Pi, Grok Build, and the Antigravity App and CLI read ${canonicalSkillsRoot(home)} without a link.`,
    ...renderItems("Skipped:", report.skipped),
    ...renderItems("Failed:", report.failures),
    ...(showRestartReminder && hasChanges(report)
      ? ["Restart the running agents to load the changes."]
      : []),
  ];
}

function renderSkills(skills: SkillOutcome[]): string[] {
  if (skills.length === 0) return ["- none"];
  return skills.map(({ name, outcome, path }) => `- ${name}: ${outcome}, ${path}`);
}

function renderLinks(directories: ClaudeDirectoryOutcome[]): string[] {
  if (directories.length === 0) return ["Links: no Claude directory exists."];
  return [
    "Links:",
    ...directories.map(
      ({ path, sources, links }) => `- ${path} (${sources.join(", ")}): ${summarizeLinks(links)}`,
    ),
  ];
}

/** Counts for the usual outcomes, names for the deleted folders. */
function summarizeLinks(links: LinkOutcome[]): string {
  const parts = LINK_COUNTS.map(
    (outcome) => [outcome, links.filter((link) => link.outcome === outcome).length] as const,
  )
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${count} ${outcome}`);
  const deleted = links.filter((link) => link.outcome === "deleted").map((link) => link.name);
  if (deleted.length > 0) parts.push(`deleted the folder ${deleted.join(", ")}`);
  return parts.length === 0 ? "no link" : parts.join(", ");
}

function renderItems(title: string, items: SkippedItem[]): string[] {
  if (items.length === 0) return [];
  return [title, ...items.map(({ item, reason }) => `- ${item}: ${reason}`)];
}

function hasChanges(report: SkillsReport): boolean {
  return (
    report.skills.some(({ outcome }) => outcome !== "unchanged") ||
    report.claudeDirectories.some(({ links }) =>
      links.some(({ outcome }) => outcome !== "unchanged"),
    )
  );
}
