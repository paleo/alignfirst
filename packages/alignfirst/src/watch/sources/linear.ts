import { arrayOf, boolean, object, optional, string } from "../../json-shape.js";
import type { Comment, IssueReading, ListReading } from "../events.js";
import type { ItemTarget, LinearSource, ListTarget } from "../watch-store.js";
import { fullListError, ignoreOtherKeys, LIST_LIMIT, nullable } from "./platform-output.js";
import { type PollContext, runJsonCli } from "./run-cli.js";

export const LINEAR_RESERVED_FLAGS = ["--limit", "-l", "--after", "--fields", "--compact"];

const named = object<Named>({ name: string }, ignoreOtherKeys);

interface Named {
  name: string;
}

// Shapes of Linearis 2026.8.0, which prints JSON on stdout.
export function readLinear(
  source: LinearSource,
  dir: string,
  context: PollContext,
): Promise<IssueReading | ListReading> {
  const { target } = source;
  if (target.type === "issues") return readList(source.cli, target, dir, context);
  return readIssue(source.cli, target, dir, context);
}

interface LinearList {
  nodes: { identifier: string; title: string }[];
  pageInfo: { hasNextPage: boolean };
}

async function readList(
  cli: string,
  target: ListTarget,
  dir: string,
  context: PollContext,
): Promise<ListReading> {
  const list = await runJsonCli(
    cli,
    ["issues", "list", ...target.filters, "--limit", String(LIST_LIMIT)],
    dir,
    context,
    object<LinearList>(
      {
        nodes: arrayOf(object({ identifier: string, title: string }, ignoreOtherKeys)),
        pageInfo: object({ hasNextPage: boolean }, ignoreOtherKeys),
      },
      ignoreOtherKeys,
    ),
  );
  if (list.pageInfo.hasNextPage) throw fullListError();
  return {
    kind: "list",
    entries: list.nodes.map((node) => ({ id: node.identifier, title: node.title })),
  };
}

interface LinearIssue {
  title: string;
  description: string | null;
  state: Named;
  // A trashed issue is archived too. Both stay readable.
  trashed?: boolean | null;
  archivedAt?: string | null;
  assignee: Named | null;
  labels: { nodes: Named[] };
  comments: { nodes: LinearComment[] };
}

interface LinearComment {
  id: string;
  createdAt: string;
  // The parent of a reply.
  parentId?: string | null;
  user: { displayName: string } | null;
}

async function readIssue(
  cli: string,
  target: ItemTarget,
  dir: string,
  context: PollContext,
): Promise<IssueReading> {
  const issue = await runJsonCli(
    cli,
    ["issues", "read", target.id, "--with-comments"],
    dir,
    context,
    object<LinearIssue>(
      {
        title: string,
        description: nullable(string),
        state: named,
        trashed: optional(nullable(boolean)),
        archivedAt: optional(nullable(string)),
        assignee: nullable(named),
        labels: object({ nodes: arrayOf(named) }, ignoreOtherKeys),
        comments: object(
          {
            nodes: arrayOf(
              object<LinearComment>(
                {
                  id: string,
                  createdAt: string,
                  parentId: optional(nullable(string)),
                  user: nullable(object({ displayName: string }, ignoreOtherKeys)),
                },
                ignoreOtherKeys,
              ),
            ),
          },
          ignoreOtherKeys,
        ),
      },
      ignoreOtherKeys,
    ),
  );
  return {
    kind: "issue",
    state: issue.trashed ? "Trashed" : issue.archivedAt ? "Archived" : issue.state.name,
    title: issue.title,
    description: issue.description ?? "",
    labels: issue.labels.nodes.map((label) => label.name),
    assignees: issue.assignee === null ? [] : [issue.assignee.name],
    comments: toComments(issue.comments.nodes),
  };
}

function toComments(nodes: LinearComment[]): Comment[] {
  const parents = new Map(nodes.map((node) => [node.id, node.parentId ?? undefined]));
  return nodes.map((node) => ({
    id: node.id,
    at: node.createdAt,
    author: node.user?.displayName ?? "unknown",
    thread: findThread(node.id, parents),
  }));
}

// The root of a reply, or the farthest ancestor that the reading names. Undefined for a root.
function findThread(id: string, parents: Map<string, string | undefined>): string | undefined {
  const visited = new Set([id]);
  let thread: string | undefined;
  let parent = parents.get(id);
  while (parent !== undefined && !visited.has(parent)) {
    visited.add(parent);
    thread = parent;
    parent = parents.get(parent);
  }
  return thread;
}
