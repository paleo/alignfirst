import {
  arrayOf,
  boolean,
  type Check,
  integerBetween,
  object,
  optional,
  record,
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
  Snapshot,
} from "../events.js";
import { newComments } from "../events.js";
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

const THREADS_TIMEOUT_MS = 5_000;
// The platform computes the mergeability meanwhile.
const UNSETTLED_MERGE_STATUSES = ["checking", "unchecked", "preparing"];
const PASSED_JOB_STATUSES = ["success", "skipped", "manual"];
const FAILED_JOB_STATUSES = ["failed", "canceled"];
// Such a pipeline ran nothing, or waits for a manual job and may hide a failure.
const INCONCLUSIVE_PIPELINE_STATUSES = ["skipped", "manual"];
// How `glab api` ends the error of a project or a pipeline that the account may not read.
const REFUSED_CALL = /\(HTTP 40[34]\)/;
const REVIEW_VERDICTS = ["requested_changes", "reviewed"];

const positiveInteger = integerBetween(1, Number.MAX_SAFE_INTEGER);
const user = object<GlUser>({ username: string }, ignoreOtherKeys);
const notesShape = arrayOf(
  object<GlNote>(
    { id: positiveInteger, system: boolean, created_at: string, author: user },
    ignoreOtherKeys,
  ),
);
// A note that GraphQL does not find is null. A discussion comes with its first note.
const threadedNote = object({
  discussion: object({ id: string, notes: object({ nodes: arrayOf(object({ id: string })) }) }),
});
const threadsShape = object({ data: record(nullable(threadedNote)) }, ignoreOtherKeys);

interface GlUser {
  username: string;
}

interface GlNote {
  id: number;
  system: boolean;
  created_at: string;
  author: GlUser;
}

export async function readGitLab(
  source: GitLabSource,
  dir: string,
  context: PollContext,
  previous: Snapshot | undefined,
): Promise<IssueReading | PullRequestReading | ListReading> {
  const { target } = source;
  if (target.type === "issues") {
    const repo = source.repo === undefined ? [] : ["--repo", source.repo];
    return readList(source.cli, [...target.filters, ...repo], dir, context);
  }
  // `glab api` replaces `:fullpath` with the project of the directory's repository.
  const project = source.repo === undefined ? ":fullpath" : encodeURIComponent(source.repo);
  const api = { cli: source.cli, project, dir, context };
  const reading = await (target.type === "mr"
    ? readMergeRequest(target, api)
    : readIssue(target, api));
  if (previous === undefined || !("lastCommentAt" in previous)) return reading;
  // Last, so that GraphQL holds back no REST call.
  const ids = newComments(reading.comments, previous).map((comment) => comment.id);
  if (ids.length === 0) return reading;
  const threads = await readThreads(api, ids);
  const comments = reading.comments.map((item) => ({ ...item, thread: threads.get(item.id) }));
  return { ...reading, comments };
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
  project_id: number;
  state: string;
  draft: boolean;
  sha: string;
  has_conflicts: boolean;
  detailed_merge_status?: string;
  head_pipeline: GlPipeline | null;
}

interface GlPipeline {
  id: number;
  // The fork, when the pipeline runs there.
  project_id: number;
  status: string;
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
          project_id: positiveInteger,
          state: string,
          draft: boolean,
          sha: string,
          has_conflicts: boolean,
          detailed_merge_status: optional(string),
          head_pipeline: nullable(
            object<GlPipeline>(
              { id: positiveInteger, project_id: positiveInteger, status: string },
              ignoreOtherKeys,
            ),
          ),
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
    checks: await readChecks(api, mr),
    reviews: reviewsOf(approvals, reviewers),
    comments: notes,
  };
}

function mergeRequestState({ state, draft }: GlMergeRequest): PullRequestState {
  if (state === "merged") return "merged";
  if (state === "closed" || state === "locked") return "closed";
  return draft ? "draft" : "open";
}

// The jobs of the head pipeline. The pipeline itself stands for them when it has no job to show: its
// fork refuses them, or it failed without any.
async function readChecks(api: ApiTarget, mr: GlMergeRequest): Promise<CheckCounts> {
  const counts: CheckCounts = { passed: 0, failed: 0, pending: 0 };
  const pipeline = mr.head_pipeline;
  if (pipeline === null) return counts;
  const jobs = await readJobs(api, pipeline, mr.project_id);
  const noJobToShow = jobs === undefined || (jobs.length === 0 && pipeline.status === "failed");
  const checks = noJobToShow ? pipelineAsJobs(pipeline) : jobs;
  for (const check of checks) ++counts[jobOutcome(check)];
  return counts;
}

// Undefined when the fork refuses its jobs: GitLab shows the pipeline to the readers of the target
// project, but its jobs only to those of the fork.
async function readJobs(
  api: ApiTarget,
  pipeline: GlPipeline,
  targetProjectId: number,
): Promise<GlJob[] | undefined> {
  try {
    return await readApi(
      api,
      `projects/${pipeline.project_id}/pipelines/${pipeline.id}/jobs?per_page=100`,
      arrayOf(object<GlJob>({ status: string, allow_failure: boolean }, ignoreOtherKeys)),
    );
  } catch (error) {
    const inFork = pipeline.project_id !== targetProjectId;
    if (inFork && error instanceof Error && REFUSED_CALL.test(error.message)) return;
    throw error;
  }
}

// One check, or none when the status tells no outcome.
function pipelineAsJobs({ status }: GlPipeline): GlJob[] {
  return INCONCLUSIVE_PIPELINE_STATUSES.includes(status) ? [] : [{ status, allow_failure: false }];
}

// A failure allowed to fail passes.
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

// The discussion of each note that is a reply: the REST notes do not name it. Without an answer in
// time, or when the poll is aborted meanwhile, the replies stay comments.
async function readThreads(api: ApiTarget, noteIds: string[]): Promise<Map<string, string>> {
  const threads = new Map<string, string>();
  const fields = "discussion { id notes(first: 1) { nodes { id } } }";
  const notes = noteIds.map((id) => `n${id}: note(id: "gid://gitlab/Note/${id}") { ${fields} }`);
  try {
    const { data } = await runJsonCli(
      api.cli,
      ["api", "graphql", "-f", `query={ ${notes.join(" ")} }`],
      api.dir,
      { ...api.context, timeoutMs: THREADS_TIMEOUT_MS },
      threadsShape,
    );
    for (const id of noteIds) {
      const discussion = data[`n${id}`]?.discussion;
      const root = discussion?.notes.nodes[0];
      if (!discussion || !root || lastSegment(root.id) === id) continue;
      threads.set(id, lastSegment(discussion.id));
    }
  } catch {}
  return threads;
}

// The REST ID in a global ID: `42` in `gid://gitlab/DiscussionNote/42`.
function lastSegment(globalId: string): string {
  return globalId.slice(globalId.lastIndexOf("/") + 1);
}
