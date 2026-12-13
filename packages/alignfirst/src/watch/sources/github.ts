import {
  arrayOf,
  boolean,
  type Check,
  integerBetween,
  object,
  optional,
  string,
} from "../../json-shape.js";
import type {
  Comment,
  CheckCounts,
  IssueReading,
  ListReading,
  PullRequestReading,
  Review,
} from "../events.js";
import type { GitHubSource, ItemTarget } from "../watch-store.js";
import { type PollContext, runJsonCli } from "./run-cli.js";
import { fullListError, ignoreOtherKeys, LIST_LIMIT, nullable } from "./platform-output.js";

export const GITHUB_RESERVED_FLAGS = [
  "--json",
  "--jq",
  "-q",
  "--template",
  "-t",
  "--limit",
  "-L",
  "--web",
  "-w",
  "--repo",
  "-R",
];

const FAILED_CONCLUSIONS = [
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
];

const positiveInteger = integerBetween(1, Number.MAX_SAFE_INTEGER);
const author = nullable(object<GhAuthor>({ login: string }, ignoreOtherKeys));
const comments = arrayOf(
  object<GhComment>({ id: string, createdAt: string, author }, ignoreOtherKeys),
);
const pullRequestShape: Check<GhPullRequest> = object<GhPullRequest>(
  {
    state: string,
    isDraft: boolean,
    headRefOid: string,
    mergeable: string,
    reviews: arrayOf(
      object<GhReview>({ submittedAt: nullable(string), author, state: string }, ignoreOtherKeys),
    ),
    comments,
    statusCheckRollup: arrayOf(
      object<GhCheck>(
        {
          __typename: string,
          status: optional(string),
          conclusion: optional(string),
          state: optional(string),
        },
        ignoreOtherKeys,
      ),
    ),
  },
  ignoreOtherKeys,
);

interface GhAuthor {
  login: string;
}

interface GhComment {
  id: string;
  createdAt: string;
  author: GhAuthor | null;
}

export function readGitHub(
  source: GitHubSource,
  dir: string,
  context: PollContext,
): Promise<IssueReading | PullRequestReading | ListReading> {
  const repo = source.repo === undefined ? [] : ["--repo", source.repo];
  const { target } = source;
  if (target.type === "issues") {
    return readList(source.cli, [...target.filters, ...repo], dir, context);
  }
  if (target.type === "pr") return readPullRequest(source.cli, target, repo, dir, context);
  return readIssue(source.cli, target, repo, dir, context);
}

interface GhListEntry {
  number: number;
  title: string;
}

async function readList(
  cli: string,
  args: string[],
  dir: string,
  context: PollContext,
): Promise<ListReading> {
  const entries = await runJsonCli(
    cli,
    // One entry more than a list holds tells a fuller list.
    ["issue", "list", ...args, "--json", "number,title", "--limit", String(LIST_LIMIT + 1)],
    dir,
    context,
    arrayOf(object<GhListEntry>({ number: positiveInteger, title: string }, ignoreOtherKeys)),
  );
  if (entries.length > LIST_LIMIT) throw fullListError();
  return {
    kind: "list",
    entries: entries.map((entry) => ({ id: `#${entry.number}`, title: entry.title })),
  };
}

interface GhIssue {
  state: string;
  stateReason: string;
  title: string;
  body: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  comments: GhComment[];
}

async function readIssue(
  cli: string,
  target: ItemTarget,
  repo: string[],
  dir: string,
  context: PollContext,
): Promise<IssueReading> {
  const fields = "state,stateReason,title,body,labels,assignees,comments";
  const issue = await runJsonCli(
    cli,
    ["issue", "view", target.id, "--json", fields, ...repo],
    dir,
    context,
    object<GhIssue>(
      {
        state: string,
        stateReason: string,
        title: string,
        body: string,
        labels: arrayOf(object({ name: string }, ignoreOtherKeys)),
        assignees: arrayOf(object({ login: string }, ignoreOtherKeys)),
        comments,
      },
      ignoreOtherKeys,
    ),
  );
  return {
    kind: "issue",
    state: issueState(issue),
    title: issue.title,
    description: issue.body,
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((assignee) => assignee.login),
    comments: issue.comments.map(toComment),
  };
}

// "open", "closed", or "closed (not planned)".
function issueState({ state, stateReason }: GhIssue): string {
  const display = state.toLowerCase();
  if (display === "open" || stateReason === "") return display;
  return `${display} (${stateReason.toLowerCase().replaceAll("_", " ")})`;
}

function toComment(comment: GhComment): Comment {
  return { id: comment.id, at: comment.createdAt, author: comment.author?.login ?? "unknown" };
}

interface GhPullRequest {
  state: string;
  isDraft: boolean;
  headRefOid: string;
  mergeable: string;
  reviews: GhReview[];
  comments: GhComment[];
  statusCheckRollup: GhCheck[];
}

interface GhReview {
  submittedAt: string | null;
  author: GhAuthor | null;
  state: string;
}

// A `CheckRun` has `status` and `conclusion`, a `StatusContext` has `state`.
interface GhCheck {
  __typename: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

async function readPullRequest(
  cli: string,
  target: ItemTarget,
  repo: string[],
  dir: string,
  context: PollContext,
): Promise<PullRequestReading> {
  const fields = "state,isDraft,headRefOid,mergeable,reviews,comments,statusCheckRollup";
  const pr = await runJsonCli(
    cli,
    ["pr", "view", target.id, "--json", fields, ...repo],
    dir,
    context,
    pullRequestShape,
  );
  return {
    kind: "pullRequest",
    state: pullRequestState(pr),
    head: pr.headRefOid,
    conflict: pr.mergeable === "UNKNOWN" ? undefined : pr.mergeable === "CONFLICTING",
    checks: countChecks(pr.statusCheckRollup),
    reviews: latestReviews(pr.reviews),
    comments: pr.comments.map(toComment),
  };
}

function pullRequestState({ state, isDraft }: GhPullRequest): PullRequestReading["state"] {
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  return isDraft ? "draft" : "open";
}

function countChecks(checks: GhCheck[]): CheckCounts {
  const counts: CheckCounts = { passed: 0, failed: 0, pending: 0 };
  for (const check of checks) ++counts[checkOutcome(check)];
  return counts;
}

function checkOutcome(check: GhCheck): keyof CheckCounts {
  if (check.__typename === "StatusContext") {
    if (check.state === "PENDING" || check.state === "EXPECTED") return "pending";
    return check.state === "FAILURE" || check.state === "ERROR" ? "failed" : "passed";
  }
  if (check.status !== "COMPLETED") return "pending";
  return FAILED_CONCLUSIONS.includes(check.conclusion ?? "") ? "failed" : "passed";
}

// The latest submitted review of each author. A pending review is the viewer's draft.
function latestReviews(reviews: GhReview[]): Review[] {
  const latest = new Map<string, Review>();
  for (const review of reviews) {
    if (review.state === "PENDING" || review.submittedAt === null) continue;
    const name = review.author?.login ?? "unknown";
    const previous = latest.get(name);
    if (previous?.at !== undefined && previous.at >= review.submittedAt) continue;
    const verdict = review.state.toLowerCase().replaceAll("_", " ");
    latest.set(name, { author: name, verdict, at: review.submittedAt });
  }
  return [...latest.values()];
}
