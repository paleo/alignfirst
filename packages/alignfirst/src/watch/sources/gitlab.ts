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
const references = object<GlReferences>({ full: string }, ignoreOtherKeys);
const notesShape = arrayOf(
  object<GlNote>(
    { id: positiveInteger, system: boolean, created_at: string, author: user },
    ignoreOtherKeys,
  ),
);
const threadedNote = object<GlThreadedNote>(
  {
    id: string,
    system: boolean,
    createdAt: string,
    author: nullable(user),
    discussion: nullable(
      object<GlDiscussion>(
        {
          id: string,
          notes: object(
            { nodes: arrayOf(object({ id: string }, ignoreOtherKeys)) },
            ignoreOtherKeys,
          ),
        },
        ignoreOtherKeys,
      ),
    ),
  },
  ignoreOtherKeys,
);
const threadedNotesShape = object<GlThreadedNotes>(
  {
    data: object(
      {
        project: object(
          {
            noteable: object(
              { notes: object({ nodes: arrayOf(threadedNote) }, ignoreOtherKeys) },
              ignoreOtherKeys,
            ),
          },
          ignoreOtherKeys,
        ),
      },
      ignoreOtherKeys,
    ),
  },
  ignoreOtherKeys,
);

interface GlUser {
  username: string;
}

// `full` is `group/project#12` for an issue, `group/project!5` for a merge request.
interface GlReferences {
  full: string;
}

interface GlNote {
  id: number;
  system: boolean;
  created_at: string;
  author: GlUser;
}

interface GlThreadedNotes {
  data: { project: { noteable: { notes: { nodes: GlThreadedNote[] } } } };
}

interface GlThreadedNote {
  id: string;
  system: boolean;
  createdAt: string;
  author: GlUser | null;
  discussion: GlDiscussion | null;
}

interface GlDiscussion {
  id: string;
  // Its first note.
  notes: { nodes: { id: string }[] };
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
    arrayOf(object<GlListEntry>({ title: string, references }, ignoreOtherKeys)),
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
  references?: GlReferences;
}

async function readIssue(target: ItemTarget, api: ApiTarget): Promise<IssueReading> {
  const path = `projects/${api.project}/issues/${target.id}`;
  const issue = await readApi(
    api,
    path,
    object<GlIssue>(
      {
        state: string,
        title: string,
        description: nullable(string),
        labels: arrayOf(string),
        assignees: arrayOf(user),
        references: optional(references),
      },
      ignoreOtherKeys,
    ),
  );
  return {
    kind: "issue",
    state: issue.state === "opened" ? "open" : issue.state,
    title: issue.title,
    description: issue.description ?? "",
    labels: issue.labels,
    assignees: issue.assignees.map((assignee) => assignee.username),
    comments: await readNotes(api, path, "issue", issue.references),
  };
}

function readApi<T>(api: ApiTarget, path: string, check: Check<T>): Promise<T> {
  return runJsonCli(api.cli, ["api", path], api.dir, api.context, check);
}

// The newest hundred notes. A system note records an action, not a comment. GraphQL alone names
// the thread of a note: when it gives no answer, the REST notes go on without threads. GitLab
// gives no references before 12.7.
async function readNotes(
  api: ApiTarget,
  path: string,
  field: "issue" | "mergeRequest",
  references: GlReferences | undefined,
): Promise<Comment[]> {
  if (references !== undefined) {
    try {
      return await readThreadedNotes(api, field, references);
    } catch (error) {
      if (api.context.signal?.aborted === true) throw error;
    }
  }
  const notes = await readApi(api, `${path}/notes?sort=desc&per_page=100`, notesShape);
  return notes
    .filter((note) => !note.system)
    .map((note) => ({
      id: String(note.id),
      at: wholeSecond(note.created_at),
      author: note.author.username,
    }));
}

async function readThreadedNotes(
  api: ApiTarget,
  field: string,
  { full }: GlReferences,
): Promise<Comment[]> {
  const separator = Math.max(full.lastIndexOf("#"), full.lastIndexOf("!"));
  const variables = [`path=${full.slice(0, separator)}`, `iid=${full.slice(separator + 1)}`];
  const { data } = await runJsonCli(
    api.cli,
    ["api", "graphql", "-f", `query=${notesQuery(field)}`, ...variables.flatMap((v) => ["-f", v])],
    api.dir,
    api.context,
    threadedNotesShape,
  );
  return data.project.noteable.notes.nodes
    .filter((note) => !note.system)
    .map((note) => ({
      id: lastSegment(note.id),
      at: wholeSecond(note.createdAt),
      author: note.author?.username ?? "unknown",
      thread: threadOf(note),
    }));
}

// Each note comes with the first note of its discussion.
function notesQuery(field: string): string {
  return `query($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    noteable: ${field}(iid: $iid) {
      notes(last: 100) {
        nodes {
          id system createdAt author { username }
          discussion { id notes(first: 1) { nodes { id } } }
        }
      }
    }
  }
}`;
}

// The discussion of a reply, under the ID that the API answers in it with. Undefined for the first
// note of a discussion.
function threadOf({ id, discussion }: GlThreadedNote): string | undefined {
  const root = discussion?.notes.nodes[0];
  if (!discussion || !root || root.id === id) return;
  return lastSegment(discussion.id);
}

// `4260018344` of `gid://gitlab/DiscussionNote/4260018344`: the ID that the REST API gives.
function lastSegment(globalId: string): string {
  return globalId.slice(globalId.lastIndexOf("/") + 1);
}

// GraphQL gives no milliseconds. Both readings zero them: a comment keeps its time from one to the
// other, and sorts with a stored cursor that holds the milliseconds of the REST API.
function wholeSecond(time: string): string {
  return time.replace(/^(.{19})(\.\d+)?/, "$1.000");
}

interface GlMergeRequest {
  state: string;
  draft: boolean;
  sha: string;
  has_conflicts: boolean;
  detailed_merge_status?: string;
  head_pipeline: { id: number; status: string } | null;
  references?: GlReferences;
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
  const [mr, approvals, reviewers] = await Promise.all([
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
          references: optional(references),
        },
        ignoreOtherKeys,
      ),
    ),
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
  const [checks, comments] = await Promise.all([
    readChecks(api, mr.head_pipeline?.id),
    readNotes(api, path, "mergeRequest", mr.references),
  ]);
  return {
    kind: "pullRequest",
    state: mergeRequestState(mr),
    head: mr.sha,
    conflict: UNSETTLED_MERGE_STATUSES.includes(mr.detailed_merge_status ?? "")
      ? undefined
      : mr.has_conflicts,
    checks,
    reviews: reviewsOf(approvals, reviewers),
    comments,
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
