import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeTempDir, runMain } from "../helpers.js";
import { httpError, installFakeCli, type Responses, STALLED } from "./fake-cli.js";

// Fixtures shaped as the outputs of gh 2.106.1, glab 1.133.0, the GitLab REST and GraphQL APIs and
// Linearis 2026.8.0, checked against the real CLIs.

const GH_ISSUE = "issue view 12 --json state,stateReason,title,body,labels,assignees,comments";
const GH_PR =
  "pr view 17 --json state,isDraft,headRefOid,mergeable,reviews,comments,statusCheckRollup";
const GH_LIST = "issue list --label bug --json number,title --limit 101";
const GL_MR = "api projects/:fullpath/merge_requests/5";
const GL_ISSUE = "api projects/group%2Fproject/issues/3";
const NOTES = "/notes?sort=desc&per_page=100";
const GL_THREADS = "api graphql -f query";
const GL_ISSUE_3 = {
  iid: 3,
  state: "opened",
  title: "Crash",
  description: null,
  labels: [],
  assignees: [],
};
// The pipeline 90 runs in the fork 2 of the project 1.
const GL_JOBS = "api projects/2/pipelines/90/jobs?per_page=100";
const GL_FORK_MR = {
  iid: 5,
  project_id: 1,
  state: "opened",
  draft: false,
  sha: "aaa111",
  has_conflicts: false,
  detailed_merge_status: "mergeable",
  head_pipeline: { id: 90, project_id: 2, status: "running" },
};
const GL_FORK_MR_RESPONSES: Responses = {
  [GL_MR]: GL_FORK_MR,
  [`${GL_MR}${NOTES}`]: [],
  [`${GL_MR}/approvals`]: { approved: false, approved_by: [] },
  [`${GL_MR}/reviewers`]: [],
};
const GL_LIST = "issue list --assignee @me --output json --per-page 100";
const GL_GROUP_LIST = "issue list --group group --output json --per-page 100";
const LINEAR_ISSUE = "issues read ABC-12 --with-comments";
const LINEAR_LIST = "issues list --team ABC --limit 100";

let base: string;
let home: string;

beforeEach(() => {
  base = makeTempDir("alignfirst-watch-");
  home = join(base, "home");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("source mapping", () => {
  it("maps a GitHub issue", async () => {
    const issue = {
      state: "OPEN",
      stateReason: "",
      title: "Crash",
      body: "Steps",
      labels: [{ id: "L1", name: "bug" }],
      assignees: [],
      comments: [
        { id: "IC_1", author: { login: "ann" }, body: "x", createdAt: "2026-12-01T10:00:00Z" },
      ],
    };
    const events = await addThenNext(
      "gh",
      { [GH_ISSUE]: issue },
      {
        [GH_ISSUE]: {
          ...issue,
          state: "CLOSED",
          stateReason: "COMPLETED",
          assignees: [{ login: "bob" }],
          comments: [
            ...issue.comments,
            { id: "IC_2", author: { login: "cid" }, body: "y", createdAt: "2026-12-02T10:00:00Z" },
          ],
        },
      },
      ["github", "issue", "12"],
    );
    expect(events).toEqual([
      event("github-issue-12", "state", "closed (completed)"),
      event("github-issue-12", "assignees", "bob"),
      event("github-issue-12", "comment", "cid"),
    ]);
  });

  it("maps a GitHub PR through a named launcher", async () => {
    const pr = {
      state: "OPEN",
      isDraft: false,
      headRefOid: "aaa111",
      mergeable: "MERGEABLE",
      reviews: [],
      comments: [],
      statusCheckRollup: [
        { __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "", name: "test" },
        { __typename: "StatusContext", state: "SUCCESS", context: "ci" },
      ],
    };
    const events = await addThenNext(
      "gh-work",
      { [GH_PR]: pr },
      {
        [GH_PR]: {
          ...pr,
          mergeable: "CONFLICTING",
          reviews: [
            {
              author: { login: "ann" },
              state: "CHANGES_REQUESTED",
              submittedAt: "2026-12-02T10:00:00Z",
            },
          ],
          statusCheckRollup: [
            { __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE", name: "test" },
            { __typename: "StatusContext", state: "SUCCESS", context: "ci" },
          ],
        },
      },
      ["github", "pr", "17", "--cli", "gh-work"],
    );
    expect(events).toEqual([
      event("github-pr-17", "review", "ann"),
      event("github-pr-17", "checks", "1 failed"),
      event("github-pr-17", "mergeability", ""),
    ]);
  });

  it("maps a GitHub issue list", async () => {
    const events = await addThenNext(
      "gh",
      { [GH_LIST]: [{ number: 1, title: "One" }] },
      { [GH_LIST]: [{ number: 2, title: "Two" }] },
      ["github", "issues", "--", "--label", "bug"],
    );
    expect(events).toEqual([
      event("github-issues", "entered", "#2"),
      event("github-issues", "left", "#1"),
    ]);
  });

  it("maps a GitLab merge request of a fork through a named launcher", async () => {
    const before: Responses = {
      ...GL_FORK_MR_RESPONSES,
      [GL_MR]: { ...GL_FORK_MR, draft: true },
      [GL_JOBS]: [{ status: "running", allow_failure: false }],
    };
    const events = await addThenNext(
      "glab-work",
      before,
      {
        ...before,
        [GL_MR]: GL_FORK_MR,
        [`${GL_MR}${NOTES}`]: [
          { id: 7, system: true, created_at: "2026-12-02T10:00:00Z", author: { username: "ann" } },
          { id: 8, system: false, created_at: "2026-12-02T11:00:00Z", author: { username: "bob" } },
        ],
        [`${GL_MR}/approvals`]: { approved: true, approved_by: [{ user: { username: "ann" } }] },
        [`${GL_MR}/reviewers`]: [{ user: { username: "cid" }, state: "requested_changes" }],
        [GL_JOBS]: [
          { status: "success", allow_failure: false },
          { status: "failed", allow_failure: true },
          { status: "manual", allow_failure: true },
        ],
      },
      ["gitlab", "mr", "5", "--cli", "glab-work"],
    );
    expect(events).toEqual([
      event("gitlab-mr-5", "state", "ready for review"),
      event("gitlab-mr-5", "review", "cid"),
      event("gitlab-mr-5", "review", "ann"),
      event("gitlab-mr-5", "comment", "bob"),
      event("gitlab-mr-5", "checks", "3 passed"),
    ]);
  });

  it.each([
    ["its fork answers 403 for the jobs", 2, httpError(403)],
    ["its fork answers 404 for the jobs", 2, httpError(404)],
    ["it has no job, in a fork", 2, []],
    ["it has no job, in the target project", 1, []],
  ])("counts a failed GitLab pipeline as one failed check when %s", async (_, project, jobs) => {
    const pipeline = { ...GL_FORK_MR.head_pipeline, project_id: project };
    const before = {
      ...GL_FORK_MR_RESPONSES,
      [GL_MR]: { ...GL_FORK_MR, head_pipeline: pipeline },
      [`api projects/${project}/pipelines/90/jobs?per_page=100`]: jobs,
    };
    const failed = { ...GL_FORK_MR, head_pipeline: { ...pipeline, status: "failed" } };
    const events = await addThenNext("glab", before, { ...before, [GL_MR]: failed }, [
      "gitlab",
      "mr",
      "5",
    ]);
    expect(events).toEqual([
      event("gitlab-mr-5", "checks", "settled: 0 passed, 1 failed, 0 pending"),
    ]);
  });

  it.each([
    ["skipped", "has no job", []],
    ["skipped", "runs in a fork that refuses its jobs", httpError(404)],
    ["manual", "runs in a fork that refuses its jobs", httpError(404)],
  ])("counts no check for a %s GitLab pipeline that %s", async (status, _, jobs) => {
    const before = { ...GL_FORK_MR_RESPONSES, [GL_JOBS]: jobs };
    const pipeline = { ...GL_FORK_MR.head_pipeline, status };
    const events = await addThenNext(
      "glab",
      before,
      { ...before, [GL_MR]: { ...GL_FORK_MR, draft: true, head_pipeline: pipeline } },
      ["gitlab", "mr", "5"],
    );
    expect(events).toEqual([event("gitlab-mr-5", "state", "back to draft")]);
  });

  it("counts the readable jobs of a manual GitLab pipeline", async () => {
    const before = {
      ...GL_FORK_MR_RESPONSES,
      [GL_JOBS]: [{ status: "running", allow_failure: false }],
    };
    const pipeline = { ...GL_FORK_MR.head_pipeline, status: "manual" };
    const events = await addThenNext(
      "glab",
      before,
      {
        ...before,
        [GL_MR]: { ...GL_FORK_MR, head_pipeline: pipeline },
        [GL_JOBS]: [
          { status: "success", allow_failure: false },
          { status: "manual", allow_failure: false },
        ],
      },
      ["gitlab", "mr", "5"],
    );
    expect(events).toEqual([event("gitlab-mr-5", "checks", "settled: 2 passed")]);
  });

  it.each([
    ["a fork answers 502", 2, 502],
    ["the target project answers 404", 1, 404],
  ])(
    "fails the poll of a GitLab merge request when %s for the jobs",
    async (_, project, status) => {
      const pipeline = { ...GL_FORK_MR.head_pipeline, project_id: project };
      const fake = installFakeCli(base, "glab", {
        ...GL_FORK_MR_RESPONSES,
        [GL_MR]: { ...GL_FORK_MR, head_pipeline: pipeline },
        [`api projects/${project}/pipelines/90/jobs?per_page=100`]: httpError(status),
      });
      const options = { cwd: base, home, env: { PATH: fake.path } };
      const added = await runMain(["watch", "add", "--owner", "o", "gitlab", "mr", "5"], options);
      expect(added.code).toBe(1);
      expect(added.stderr).toContain(`HTTP ${status}`);
    },
  );

  it("maps a GitLab issue of another repository", async () => {
    const issue = {
      iid: 3,
      state: "opened",
      title: "Crash",
      description: null,
      labels: ["bug"],
      assignees: [],
    };
    const before: Responses = { [GL_ISSUE]: issue, [`${GL_ISSUE}${NOTES}`]: [] };
    const events = await addThenNext(
      "glab",
      before,
      { ...before, [GL_ISSUE]: { ...issue, state: "closed", labels: [] } },
      ["gitlab", "issue", "3", "--repo", "group/project"],
    );
    expect(events).toEqual([
      event("gitlab-issue-3", "state", "closed"),
      event("gitlab-issue-3", "labels", "bug"),
    ]);
  });

  it("names the thread of a GitLab reply written in the second of the last comment", async () => {
    const root = glNote(8, "2026-12-02T11:00:00.660Z", "bob");
    const events = await addThenNext(
      "glab",
      { [GL_ISSUE]: GL_ISSUE_3, [`${GL_ISSUE}${NOTES}`]: [root] },
      {
        [GL_ISSUE]: GL_ISSUE_3,
        [`${GL_ISSUE}${NOTES}`]: [
          glNote(11, "2026-12-02T14:00:00.000Z", "eve"),
          glNote(10, "2026-12-02T13:00:00.000Z", "dan"),
          glNote(9, "2026-12-02T11:00:00.900Z", "cid"),
          root,
        ],
        // GraphQL does not find the note 11.
        [GL_THREADS]: { data: { n9: glThread("d1", 8), n10: glThread("d2", 10), n11: null } },
      },
      ["gitlab", "issue", "3", "--repo", "group/project"],
    );
    expect(events).toEqual([
      event("gitlab-issue-3", "reply", "by cid in thread d1"),
      event("gitlab-issue-3", "comment", "by dan"),
      event("gitlab-issue-3", "comment", "by eve"),
    ]);
  });

  it.each([
    ["fails", {}],
    ["stalls until the deadline", { [GL_THREADS]: STALLED }],
  ])("reports a GitLab reply once, as a comment, when GraphQL %s", async (_, noThreads) => {
    const root = glNote(8, "2026-12-02T11:00:00.660Z", "bob");
    const reply = glNote(9, "2026-12-02T12:00:00.500Z", "cid");
    const before = { [GL_ISSUE]: GL_ISSUE_3, [`${GL_ISSUE}${NOTES}`]: [root] };
    const fake = installFakeCli(base, "glab", before);
    const options = { cwd: base, home, env: { PATH: fake.path } };
    const add = ["gitlab", "issue", "3", "--repo", "group/project"];
    const next = ["watch", "next", "--owner", "o", "--json", "--timeout", "2s"];
    expect((await runMain(["watch", "add", "--owner", "o", ...add], options)).code).toBe(0);

    fake.respond({ ...before, [`${GL_ISSUE}${NOTES}`]: [reply, root], ...noThreads });
    const first = await runMain(next, options);
    expect(JSON.parse(first.stdout)).toEqual([event("gitlab-issue-3", "comment", "by cid")]);

    fake.respond({
      ...before,
      [`${GL_ISSUE}${NOTES}`]: [glNote(10, "2026-12-02T13:00:00.000Z", "dan"), reply, root],
      [GL_THREADS]: { data: { n10: glThread("d1", 8) } },
    });
    const second = await runMain(next, options);
    expect(JSON.parse(second.stdout)).toEqual([
      event("gitlab-issue-3", "reply", "by dan in thread d1"),
    ]);
  });

  it("maps a GitLab issue list", async () => {
    const events = await addThenNext(
      "glab",
      { [GL_LIST]: [glIssue("group/a", 1, "One")] },
      { [GL_LIST]: [glIssue("group/a", 1, "One"), glIssue("group/a", 2, "Two")] },
      ["gitlab", "issues", "--", "--assignee", "@me"],
    );
    expect(events).toEqual([event("gitlab-issues", "entered", "group/a#2")]);
  });

  it("tells apart the issues of a GitLab group that share an IID", async () => {
    const events = await addThenNext(
      "glab",
      { [GL_GROUP_LIST]: [glIssue("group/a", 12, "Crash")] },
      { [GL_GROUP_LIST]: [glIssue("group/b", 12, "Crash")] },
      ["gitlab", "issues", "--", "--group", "group"],
    );
    expect(events).toEqual([
      event("gitlab-issues", "entered", "group/b#12"),
      event("gitlab-issues", "left", "group/a#12"),
    ]);
  });

  it("maps a Linear issue through a named launcher", async () => {
    const issue = {
      id: "uuid",
      identifier: "ABC-12",
      title: "Crash",
      description: "Steps",
      state: { id: "s1", name: "Todo" },
      assignee: null,
      labels: { nodes: [] },
      comments: { nodes: [] },
    };
    const events = await addThenNext(
      "lin",
      { [LINEAR_ISSUE]: issue },
      {
        [LINEAR_ISSUE]: {
          ...issue,
          state: { id: "s2", name: "In Progress" },
          assignee: { id: "u1", name: "Ann" },
          comments: {
            nodes: [{ id: "cm1", createdAt: "2026-12-02T10:00:00Z", user: { displayName: "Bob" } }],
          },
        },
      },
      ["linear", "issue", "ABC-12", "--cli", "lin"],
    );
    expect(events).toEqual([
      event("linear-issue-ABC-12", "state", "In Progress"),
      event("linear-issue-ABC-12", "assignees", "Ann"),
      event("linear-issue-ABC-12", "comment", "Bob"),
    ]);
  });

  it("names the root comment of a nested Linear reply", async () => {
    const root = {
      id: "cm1",
      createdAt: "2026-12-01T10:00:00Z",
      parentId: null,
      user: { displayName: "Ann" },
    };
    const reply = {
      id: "cm2",
      createdAt: "2026-12-02T10:00:00Z",
      parentId: "cm1",
      user: { displayName: "Bob" },
    };
    const issue = {
      title: "Crash",
      description: null,
      state: { name: "Todo" },
      assignee: null,
      labels: { nodes: [] },
      comments: { nodes: [root] },
    };
    const events = await addThenNext(
      "lin",
      { [LINEAR_ISSUE]: issue },
      { [LINEAR_ISSUE]: { ...issue, comments: { nodes: [reply, root] } } },
      ["linear", "issue", "ABC-12", "--cli", "lin"],
    );
    expect(events).toEqual([event("linear-issue-ABC-12", "reply", "cm1")]);
  });

  it("reports a trashed Linear issue as a state change", async () => {
    const issue = {
      title: "Crash",
      description: null,
      state: { name: "Backlog" },
      trashed: null,
      archivedAt: null,
      assignee: null,
      labels: { nodes: [] },
      comments: { nodes: [] },
    };
    const events = await addThenNext(
      "lin",
      { [LINEAR_ISSUE]: issue },
      { [LINEAR_ISSUE]: { ...issue, trashed: true, archivedAt: "2026-12-02T10:00:00Z" } },
      ["linear", "issue", "ABC-12", "--cli", "lin"],
    );
    expect(events).toEqual([event("linear-issue-ABC-12", "state", "Trashed")]);
  });

  it("lists a Linear list watch with its launcher before the filters", async () => {
    const list = { nodes: [], pageInfo: { hasNextPage: false } };
    const fake = installFakeCli(base, "lin", { [LINEAR_LIST]: list });
    const options = { cwd: base, home, env: { PATH: fake.path } };
    const add = ["linear", "issues", "--cli", "lin", "--", "--team", "ABC"];
    expect((await runMain(["watch", "add", "--owner", "o", ...add], options)).code).toBe(0);
    const listed = await runMain(["watch", "list", "--owner", "o"], options);
    expect(listed.stdout).toContain("linear issues --cli lin -- --team ABC");
  });

  it("keeps a multi-line CLI error whole in a failed poll", async () => {
    const options = { cwd: base, home, env: { PATH: process.env.PATH } };
    const fail = `printf '{\n  "error": "Issue not found"\n}\n' >&2; exit 1`;
    const added = await runMain(
      ["watch", "add", "--owner", "o", "command", "--run", fail],
      options,
    );
    expect(added.code).toBe(1);
    expect(added.stderr).toContain('"error": "Issue not found"');
  });

  it("maps a Linear issue list", async () => {
    const list = (...nodes: object[]) => ({ nodes, pageInfo: { hasNextPage: false } });
    const events = await addThenNext(
      "linearis",
      { [LINEAR_LIST]: list({ identifier: "ABC-1", title: "One" }) },
      { [LINEAR_LIST]: list() },
      ["linear", "issues", "--", "--team", "ABC"],
    );
    expect(events).toEqual([event("linear-issues", "left", "ABC-1")]);
  });
});

async function addThenNext(
  cli: string,
  before: Responses,
  after: Responses,
  addArgs: string[],
): Promise<unknown> {
  const fake = installFakeCli(base, cli, before);
  const options = { cwd: base, home, env: { PATH: fake.path } };
  const added = await runMain(["watch", "add", "--owner", "o", ...addArgs], options);
  expect(added).toMatchObject({ code: 0, stderr: "" });
  fake.respond(after);
  const next = await runMain(["watch", "next", "--owner", "o", "--json"], options);
  expect(next).toMatchObject({ code: 0, stderr: "" });
  return JSON.parse(next.stdout);
}

function event(watch: string, type: string, summaryPart: string) {
  return { watch, type, summary: expect.stringContaining(summaryPart), at: expect.any(String) };
}

function glNote(id: number, createdAt: string, username: string) {
  return { id, system: false, created_at: createdAt, author: { username } };
}

// What GraphQL gives for a note of the discussion that starts with the note `root`.
function glThread(discussion: string, root: number) {
  return {
    discussion: {
      id: `gid://gitlab/Discussion/${discussion}`,
      notes: { nodes: [{ id: `gid://gitlab/DiscussionNote/${root}` }] },
    },
  };
}

// An entry of `glab issue list --output json`, reduced to what the list reads.
function glIssue(project: string, iid: number, title: string) {
  return { iid, title, references: { short: `#${iid}`, full: `${project}#${iid}` } };
}
