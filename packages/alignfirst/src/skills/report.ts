import type { CommandContext } from "../context.js";
import { canonicalSkillsRoot } from "./locations.js";

/** The item of a report that skips the whole operation. */
const WHOLE_OPERATION = "skills";
const LINK_COUNTS = ["created", "unchanged", "removed"] as const;
/** The outcomes listed by name, with their wording. */
const NAMED_LINK_OUTCOMES = [
  ["relinked", "relinked"],
  ["deleted", "deleted the folder"],
] as const;

/** What a skill operation did, and what it skipped. */
export interface SkillsReport {
  skills: SkillOutcome[];
  claudeDirectories: ClaudeDirectoryOutcome[];
  skipped: SkippedItem[];
  /** The directories that refused the write. */
  failures: SkippedItem[];
  /** Printed on stderr, each as a `Warning:` line. */
  warnings: string[];
  lock?: LockOutcome;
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
  /** `relinked` replaced another symlink, `deleted` a folder or a file. */
  outcome: "created" | "relinked" | "deleted" | "unchanged" | "removed";
}

export interface SkippedItem {
  item: string;
  reason: string;
}

/** The entries removed from the `npx skills` lock. */
export interface LockOutcome {
  path: string;
  removed: string[];
}

export function emptyReport(): SkillsReport {
  return { skills: [], claudeDirectories: [], skipped: [], failures: [], warnings: [] };
}

/** A report that skips the whole operation, for a state or an option. */
export function skippedReport(reason: string, warnings: readonly string[] = []): SkillsReport {
  return {
    ...emptyReport(),
    skipped: [{ item: WHOLE_OPERATION, reason }],
    warnings: [...warnings],
  };
}

/** The report on stdout, then its warnings on stderr. */
export function writeSkillsReport(ctx: CommandContext, report: SkillsReport): void {
  ctx.stdout.write(`${renderReport(ctx.home, report).join("\n")}\n`);
  for (const warning of report.warnings) ctx.stderr.write(`Warning: ${warning}\n`);
}

function renderReport(home: string, report: SkillsReport): string[] {
  const skipped = wholeOperationSkip(report);
  if (skipped !== undefined) return [`Skills skipped: ${skipped}.`];
  return [
    "Skills, default variant (it calls `alignfirst`):",
    ...renderSkills(report.skills),
    ...renderLinks(report.claudeDirectories),
    `Codex, Pi, and the Antigravity App and CLI read ${canonicalSkillsRoot(home)} without a link.`,
    ...renderItems("Skipped:", report.skipped),
    ...renderItems("Failed:", report.failures),
    ...renderLock(report.lock),
    ...(hasChanges(report) ? ["Restart the running agents to load the changes."] : []),
  ];
}

function wholeOperationSkip(report: SkillsReport): string | undefined {
  const [first, ...others] = report.skipped;
  const onlySkip =
    report.skills.length === 0 && report.claudeDirectories.length === 0 && others.length === 0;
  return onlySkip && first?.item === WHOLE_OPERATION ? first.reason : undefined;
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

/** Counts for the usual outcomes, names for the replacements. */
function summarizeLinks(links: LinkOutcome[]): string {
  const parts = LINK_COUNTS.map(
    (outcome) => [outcome, links.filter((link) => link.outcome === outcome).length] as const,
  )
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${count} ${outcome}`);
  for (const [outcome, wording] of NAMED_LINK_OUTCOMES) {
    const names = links.filter((link) => link.outcome === outcome).map((link) => link.name);
    if (names.length > 0) parts.push(`${wording} ${names.join(", ")}`);
  }
  return parts.length === 0 ? "no link" : parts.join(", ");
}

function renderItems(title: string, items: SkippedItem[]): string[] {
  if (items.length === 0) return [];
  return [title, ...items.map(({ item, reason }) => `- ${item}: ${reason}`)];
}

function renderLock(lock: LockOutcome | undefined): string[] {
  if (lock === undefined || lock.removed.length === 0) return [];
  return [`Removed from the npx skills lock ${lock.path}: ${lock.removed.join(", ")}.`];
}

function hasChanges(report: SkillsReport): boolean {
  return (
    report.skills.some(({ outcome }) => outcome !== "unchanged") ||
    report.claudeDirectories.some(({ links }) =>
      links.some(({ outcome }) => outcome !== "unchanged"),
    ) ||
    (report.lock !== undefined && report.lock.removed.length > 0)
  );
}
