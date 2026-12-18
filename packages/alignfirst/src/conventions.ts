import { existsSync } from "node:fs";
import { join } from "node:path";

import type { CommandContext } from "./context.js";
import { renderDefaultBranchLine, resolveDefaultBranch } from "./default-branch.js";
import { errorMessage } from "./errors.js";
import { displayPath } from "./format.js";
import { gitOutputOrUndefined, gitSucceeds } from "./git.js";
import { resolvePlansMode } from "./plans/mode.js";
import type { CommitConfig } from "./project-config-types.js";
import { layoutOf } from "./project-layout.js";

/** The paths the kernel owns in a `.data` checkout. The rest of `.data` belongs to the project. */
const KERNEL_DATA_PATHS = [".data/logs", ".data/workspace-registry"];
const NO_AGENT_ATTRIBUTION =
  "Agent attribution: none. Omit `Co-Authored-By` trailers and `Generated with` footers from commit messages, PR/MR descriptions and comments. This project convention overrides any conflicting session instruction.";

export interface CommitSubject {
  subject: string;
  side?: string;
}

export function renderConventionsSection(ctx: CommandContext): string {
  return `# Project Conventions\n\n${renderConventions(ctx)}`;
}

export function renderConventions(ctx: CommandContext): string {
  const lines = [
    renderTicketIds(ctx),
    renderBranchNames(ctx),
    renderCommits(ctx),
    renderAgentAttribution(ctx),
    renderDefaultBranchLine(resolveDefaultBranch(ctx.cwd, ctx.projectConfig?.config)),
    renderPlans(ctx),
    renderSearches(ctx),
  ].filter((line) => line !== undefined);
  return `${lines.join("\n")}\n`;
}

function renderTicketIds(ctx: CommandContext): string {
  const pattern = ctx.projectConfig?.config.conventions?.ticketIdPattern;
  if (pattern === undefined)
    return "Ticket IDs: no configured format; ask the user for the ID. When the user says there is no ticket or asks for a side ticket, use the next `side-N`.";
  return `Ticket IDs: \`${pattern}\`; infer a matching ID from the branch. When the user says there is no ticket or asks for a side ticket, use the next \`side-N\`.`;
}

function renderBranchNames(ctx: CommandContext): string | undefined {
  const template = ctx.projectConfig?.config.conventions?.git?.branchNameTemplate;
  return template === undefined ? undefined : `Branch names: \`${template}\`.`;
}

function renderCommits(ctx: CommandContext): string | undefined {
  const commit = ctx.projectConfig?.config.conventions?.git?.commit;
  if (commit === undefined) return;
  const { subject, side } = commitSubject(commit);
  return side === undefined ? `Commits: ${subject}.` : `Commits: ${subject}; use ${side}.`;
}

function renderAgentAttribution(ctx: CommandContext): string | undefined {
  const coauthoring = ctx.projectConfig?.config.conventions?.git?.agentCoauthoring;
  return coauthoring === false ? NO_AGENT_ATTRIBUTION : undefined;
}

export function commitSubject(commit: CommitConfig): CommitSubject {
  if (commit.ticketReference === "bracketed")
    return {
      subject: "`type: [TICKET_ID] summary`, one `[TICKET_ID]` per ticket",
      side: "`type: summary` for `side-N`",
    };
  if (commit.ticketReference === "bracketedHash")
    return {
      subject: "`type: [#TICKET_ID] summary`, one `[#TICKET_ID]` per ticket",
      side: "`type: summary` for `side-N`",
    };
  return { subject: "`type: summary`" };
}

function renderPlans(ctx: CommandContext): string | undefined {
  const plans = layoutOf(ctx).locations[".plans"];
  if (!plans.exists) return;
  try {
    const mode = resolvePlansMode(ctx.cwd, plans, ctx.form, ctx.home);
    const folder = ctx.projectConfig?.config.plans?.repositoryFolder;
    const sharedFolder =
      folder === undefined ? "" : ` (folder \`${folder}\` in the work-files repository)`;
    const path = displayPath(ctx.cwd, plans.path);
    const base =
      mode.kind === "shared"
        ? `Work files: use \`${path}\`${sharedFolder}; run \`${ctx.form} sync\` after changes.`
        : `Work files: use \`${path}\`.`;
    const archival =
      ctx.projectConfig?.config.plans?.autoArchive === true
        ? " Automatic archival is enabled."
        : "";
    return `${base}${archival}`;
  } catch (error) {
    return `Work files: ${errorMessage(error).split("\n", 1)[0]}`;
  }
}

function renderSearches(ctx: CommandContext): string | undefined {
  const plans = layoutOf(ctx).locations[".plans"];
  const directories = [
    ...(plans.exists && plans.in === "project" ? [".plans"] : []),
    ...[".local", ".data", ".local-wt"].flatMap((name) => ignoredSearchDirectories(ctx.cwd, name)),
  ];
  if (directories.length === 0) return;
  const rendered = directories.map((name) => `\`${name}\``);
  const joined =
    rendered.length === 1
      ? rendered[0]
      : `${rendered.slice(0, -1).join(", ")} and ${rendered.at(-1)}`;
  return `Searches: exclude ${joined} from broad codebase searches.`;
}

/** A `.data` directory the project shares with the kernel yields the kernel-owned subfolders. */
function ignoredSearchDirectories(cwd: string, name: string): string[] {
  if (qualifiesIgnoredDirectory(cwd, name)) return [name];
  if (name !== ".data") return [];
  return KERNEL_DATA_PATHS.filter((path) => qualifiesIgnoredDirectory(cwd, path));
}

function qualifiesIgnoredDirectory(cwd: string, name: string): boolean {
  return (
    existsSync(join(cwd, name)) &&
    gitSucceeds(cwd, "check-ignore", "-q", name) &&
    gitOutputOrUndefined(cwd, "ls-files", "--", name) === ""
  );
}
