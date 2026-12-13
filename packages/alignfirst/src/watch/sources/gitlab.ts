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
  PullRequestState,
  Review,
} from "../events.js";
import type { GitLabSource, ItemTarget } from "../watch-store.js";
import { fullListError, ignoreOtherKeys, LIST_LIMIT, nullable } from "./platform-output.js";
import { type PollContext, runJsonCli } from "./run-cli.js";

export const GITLAB_RESERVED_FLAGS = [
  "--output",
  "-O",
  "--output-format",
  "-F",
  "--per-page",
  "-P",
  "--page",
  "-p",
  "--jq",
  "--repo",
  "-R",
];

// The platform computes the mergeability meanwhile.
const UNSETTLED_MERGE_STATUSES = ["checking", "unchecked", "preparing"];
const PASSED_JOB_STATUSES = ["success", "skipped", "manual"];
const FAILED_JOB_STATUSES = ["failed", "canceled"];
const REVIEW_VERDICTS = ["requested_changes", "reviewed"];

const positiveInteger = integerBetween(1, Number.MAX_SAFE_INTEGER);
const user = object<GlUser>({ username: string }, ignoreOtherKeys);
const notesShape = arrayOf(
  object<GlNote>(
    { id: positiveInteger, system: boolean, created_at: string, author: user },
    ignoreOtherKeys,
  ),
);

interface GlUser {
  username: string;
}

interface GlNote {
  id: number;
  system: boolean;
  created_at: string;
  author: GlUser;
}

export function readGitLab(
  source: GitLabSource,
  dir: string,
  context: PollContext,
): Promise<IssueReading | PullRequestReading | ListReading> {
  const { target } = source;
  if (target.type === "issues") {
    const repo = source.repo === undefined ? [] : ["--repo", source.repo];
    return readList(source.cli, [...target.filters, ...repo], dir, context);
  }
  // `glab api` replaces `:fullpath` with the project of the directory's repository.
  const project = source.repo === undefined ? ":fullpath" : encodeURIComponent(source.repo);
  const api = { cli: source.cli, project, dir, context };
  if (target.type === "mr") return readMergeRequest(target, api);
  return readIssue(target, api);
}

interface GlListEntry {
  title: string;
  references: GlReferences;
}

interface GlReferences {
  full: string;
}

// The full reference, `group/project#12`, identifies an issue across the projects of a group.
async function readList(
  cli: string,
  args: string[],
  dir: string,
  context: PollContext,
): Promise<ListReading> {
  const entries = await runJsonCli(
    cli,
    ["issue", "list", ...args, "--output", "json", "--per-page", String(LIST_LIMIT)],
    dir,
    context,
    arrayOf(
      object<GlListEntry>(
        {
          title: string,
          references: object<GlReferences>({ full: string }, ignoreOtherKeys),
        },
        ignoreOtherKeys,
      ),
    ),
  );
  // A full page may hide more entries.
  if (entries.length >= LIST_LIMIT) throw fullListError();
  return {
    kind: "list",
    entries: entries.map((entry) => ({ id: entry.references.full, title: entry.title })),
  };
}

interface ApiTarget {
  cli: string;
  project: string;
  dir: string;
  context: PollContext;
}

interface GlIssue {
  state: string;
  title: string;
  description: string | null;
  labels: string[];
  assignees: GlUser[];
}

async function readIssue(target: ItemTarget, api: ApiTarget): Promise<IssueReading> {
  const path = `projects/${api.project}/issues/${target.id}`;
  const [issue, notes] = await Promise.all([
    readApi(
      api,
      path,
      object<GlIssue>(
        {
          state: string,
          title: string,
          description: nullable(string),
          labels: arrayOf(string),
          assignees: arrayOf(user),
        },
        ignoreOtherKeys,
      ),
    ),
    readNotes(api, path),
  ]);
  return {
    kind: "issue",
    state: issue.state === "opened" ? "open" : issue.state,
    title: issue.title,
    description: issue.description ?? "",
    labels: issue.labels,
    assignees: issue.assignees.map((assignee) => assignee.username),
    comments: notes,
  };
}

function readApi<T>(api: ApiTarget, path: string, check: Check<T>): Promise<T> {
  return runJsonCli(api.cli, ["api", path], api.dir, api.context, check);
}

// The newest hundred notes. A system note records an action, not a comment.
async function readNotes(api: ApiTarget, path: string): Promise<Comment[]> {
  const notes = await readApi(api, `${path}/notes?sort=desc&per_page=100`, notesShape);
  return notes
    .filter((note) => !note.system)
    .map((note) => ({ id: String(note.id), at: note.created_at, author: note.author.username }));
}

interface GlMergeRequest {
  state: string;
  draft: boolean;
  sha: string;
  has_conflicts: boolean;
  detailed_merge_status?: string;
  head_pipeline: { id: number; status: string } | null;
}

interface GlApprovals {
  approved_by: { user: GlUser }[];
}

interface GlReviewer {
  user: GlUser;
  state: string;
}

interface GlJob {
  status: string;
  allow_failure: boolean;
}

async function readMergeRequest(target: ItemTarget, api: ApiTarget): Promise<PullRequestReading> {
  const path = `projects/${api.project}/merge_requests/${target.id}`;
  const [mr, notes, approvals, reviewers] = await Promise.all([
    readApi(
      api,
      path,
      object<GlMergeRequest>(
        {
          state: string,
          draft: boolean,
          sha: string,
          has_conflicts: boolean,
          detailed_merge_status: optional(string),
          head_pipeline: nullable(object({ id: positiveInteger, status: string }, ignoreOtherKeys)),
        },
        ignoreOtherKeys,
      ),
    ),
    readNotes(api, path),
    readApi(
      api,
      `${path}/approvals`,
      object<GlApprovals>(
        { approved_by: arrayOf(object({ user }, ignoreOtherKeys)) },
        ignoreOtherKeys,
      ),
    ),
    readApi(
      api,
      `${path}/reviewers`,
      arrayOf(object<GlReviewer>({ user, state: string }, ignoreOtherKeys)),
    ),
  ]);
  return {
    kind: "pullRequest",
    state: mergeRequestState(mr),
    head: mr.sha,
    conflict: UNSETTLED_MERGE_STATUSES.includes(mr.detailed_merge_status ?? "")
      ? undefined
      : mr.has_conflicts,
    checks: await readChecks(api, mr.head_pipeline?.id),
    reviews: reviewsOf(approvals, reviewers),
    comments: notes,
  };
}

function mergeRequestState({ state, draft }: GlMergeRequest): PullRequestState {
  if (state === "merged") return "merged";
  if (state === "closed" || state === "locked") return "closed";
  return draft ? "draft" : "open";
}

// The jobs of the head pipeline. A failure allowed to fail passes.
async function readChecks(api: ApiTarget, pipelineId: number | undefined): Promise<CheckCounts> {
  const counts: CheckCounts = { passed: 0, failed: 0, pending: 0 };
  if (pipelineId === undefined) return counts;
  const jobs = await readApi(
    api,
    `projects/${api.project}/pipelines/${pipelineId}/jobs?per_page=100`,
    arrayOf(object<GlJob>({ status: string, allow_failure: boolean }, ignoreOtherKeys)),
  );
  for (const job of jobs) ++counts[jobOutcome(job)];
  return counts;
}

function jobOutcome(job: GlJob): keyof CheckCounts {
  if (PASSED_JOB_STATUSES.includes(job.status)) return "passed";
  if (job.status === "failed" && job.allow_failure) return "passed";
  return FAILED_JOB_STATUSES.includes(job.status) ? "failed" : "pending";
}

// An approver gives the verdict `approved`; a reviewer that reviewed or requested changes gives
// that verdict.
function reviewsOf(approvals: GlApprovals, reviewers: GlReviewer[]): Review[] {
  const verdicts = new Map<string, string>();
  for (const reviewer of reviewers) {
    if (!REVIEW_VERDICTS.includes(reviewer.state)) continue;
    verdicts.set(reviewer.user.username, reviewer.state.replaceAll("_", " "));
  }
  for (const approval of approvals.approved_by) verdicts.set(approval.user.username, "approved");
  return [...verdicts].map(([author, verdict]) => ({ author, verdict }));
}
