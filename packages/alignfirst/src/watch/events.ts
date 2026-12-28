import { createHash } from "node:crypto";

// `failing` is emitted once, when the count of consecutive failed polls reaches it.
const FAILING_THRESHOLD = 5;
const EXCERPT_MAX_LINES = 10;
const EXCERPT_MAX_CHARACTERS = 1_000;
const NO_CHECKS: CheckCounts = { passed: 0, failed: 0, pending: 0 };

// What a source reads, normalized across platforms.
export type Reading =
  | IssueReading
  | PullRequestReading
  | ListReading
  | OutputReading
  | MessageReading
  | DiscussionReading;

export interface IssueReading {
  kind: "issue";
  // Display text: "open", "closed (completed)", or a Linear status name.
  state: string;
  title: string;
  description: string;
  labels: string[];
  assignees: string[];
  comments: Comment[];
}

export interface Comment {
  // Stable on the platform.
  id: string;
  // ISO time, compared as text.
  at: string;
  author: string;
  // The ID of the thread that a reply belongs to, as the platform takes it to answer there.
  thread?: string;
}

export interface PullRequestReading {
  kind: "pullRequest";
  state: PullRequestState;
  head: string;
  // Absent while the platform computes it: the snapshot keeps its previous value.
  conflict?: boolean;
  checks: CheckCounts;
  // The latest verdict of each reviewer.
  reviews: Review[];
  comments: Comment[];
}

export type PullRequestState = "open" | "draft" | "merged" | "closed";

export interface CheckCounts {
  passed: number;
  failed: number;
  pending: number;
}

export interface Review {
  author: string;
  verdict: string;
  // The submission time, on GitHub only.
  at?: string;
}

export interface ListReading {
  kind: "list";
  entries: ListEntry[];
}

export interface ListEntry {
  // As displayed: `#12` or `ABC-12`.
  id: string;
  title: string;
}

export interface OutputReading {
  kind: "output";
  text: string;
}

/** What a message watch reports: nothing until an event ends it. */
export interface MessageReading {
  kind: "message";
  end?: EventDraft;
}

/** The numbers are those of the messages, oldest first. */
export interface DiscussionReading {
  kind: "discussion";
  /** The unread messages of the other side. */
  unread: number[];
  /** The messages of the owner that the other side has read; empty without `--reads`. */
  read: number[];
  /** The command that prints the unread messages. */
  checkCommand: string;
  /** The summary of the closure, once the discussion is closed. */
  closed?: string;
}

// What the next comparison needs, never the full content of an issue or a PR/MR.
export type Snapshot =
  | IssueSnapshot
  | PullRequestSnapshot
  | ListSnapshot
  | OutputReading
  | MessageSnapshot
  | DiscussionSnapshot;

export interface IssueSnapshot extends CommentCursor {
  kind: "issue";
  state: string;
  title: string;
  descriptionHash: string;
  labels: string[];
  assignees: string[];
}

// The newest comment time, and the comments at that time: times have a whole-second precision.
export interface CommentCursor {
  lastCommentAt: string | null;
  lastCommentIds: string[];
}

export interface PullRequestSnapshot extends CommentCursor {
  kind: "pullRequest";
  state: PullRequestState;
  head: string;
  // The last known value; null before the platform has computed one.
  conflict: boolean | null;
  // The checks of `head`.
  checks: CheckCounts;
  reviews: Review[];
}

export interface ListSnapshot {
  kind: "list";
  entries: ListEntry[];
}

export interface MessageSnapshot {
  kind: "message";
}

/**
 * The highest numbers reported, 0 before the first one. A side reads all its waiting messages at
 * once, so no message with a lower number is reported later.
 */
export interface DiscussionSnapshot {
  kind: "discussion";
  lastUnread: number;
  lastRead: number;
}

export interface Comparison {
  events: EventDraft[];
  snapshot: Snapshot;
  /** The source has nothing more to report: the watch ends with these events. */
  ended?: boolean;
}

// An event without its watch and its time.
export interface EventDraft {
  type: string;
  summary: string;
}

// Without a previous snapshot of the same kind, the reading is a baseline: no event, unless it ends
// the watch.
export function compareReading(previous: Snapshot | undefined, reading: Reading): Comparison {
  switch (reading.kind) {
    case "issue":
      return compareIssue(previous?.kind === "issue" ? previous : undefined, reading);
    case "pullRequest":
      return comparePullRequest(previous?.kind === "pullRequest" ? previous : undefined, reading);
    case "list":
      return compareList(previous?.kind === "list" ? previous : undefined, reading);
    case "output":
      return compareOutput(previous?.kind === "output" ? previous : undefined, reading);
    case "message":
      return compareMessage(reading);
    case "discussion":
      return compareDiscussion(previous?.kind === "discussion" ? previous : undefined, reading);
  }
}

function compareIssue(previous: IssueSnapshot | undefined, reading: IssueReading): Comparison {
  const snapshot: IssueSnapshot = {
    kind: "issue",
    state: reading.state,
    title: reading.title,
    descriptionHash: hash(reading.description),
    labels: [...reading.labels].sort(),
    assignees: [...reading.assignees].sort(),
    ...commentCursor(reading.comments, previous),
  };
  if (previous === undefined) return { events: [], snapshot };
  const events: EventDraft[] = [];
  if (snapshot.state !== previous.state) {
    events.push({ type: "state", summary: `${previous.state} → ${snapshot.state}` });
  }
  if (snapshot.title !== previous.title) events.push({ type: "edited", summary: "title" });
  if (snapshot.descriptionHash !== previous.descriptionHash) {
    events.push({ type: "edited", summary: "description" });
  }
  events.push(...setEvents("labels", previous.labels, snapshot.labels));
  events.push(...setEvents("assignees", previous.assignees, snapshot.assignees));
  events.push(...commentEvents(reading.comments, previous));
  return { events, snapshot };
}

function setEvents(type: string, previous: string[], current: string[]): EventDraft[] {
  const added = current.filter((item) => !previous.includes(item));
  const removed = previous.filter((item) => !current.includes(item));
  const parts = [
    ...(added.length > 0 ? [`added ${added.join(", ")}`] : []),
    ...(removed.length > 0 ? [`removed ${removed.join(", ")}`] : []),
  ];
  return parts.length > 0 ? [{ type, summary: parts.join("; ") }] : [];
}

function commentEvents(comments: Comment[], previous: CommentCursor): EventDraft[] {
  return newComments(comments, previous)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(commentEvent);
}

// A comment is new after the cursor's time, or at that time under an ID the cursor lacks.
export function newComments(comments: Comment[], previous: CommentCursor): Comment[] {
  const { lastCommentAt, lastCommentIds } = previous;
  return comments.filter(
    (comment) =>
      lastCommentAt === null ||
      comment.at > lastCommentAt ||
      (comment.at === lastCommentAt && !lastCommentIds.includes(comment.id)),
  );
}

function commentEvent({ author, thread }: Comment): EventDraft {
  if (thread === undefined) return { type: "comment", summary: `by ${author}` };
  return { type: "reply", summary: `by ${author} in thread ${thread}` };
}

function commentCursor(comments: Comment[], previous: CommentCursor | undefined): CommentCursor {
  const lastCommentAt = newestTime(comments, previous?.lastCommentAt ?? null);
  const atLast = comments.filter((comment) => comment.at === lastCommentAt);
  return { lastCommentAt, lastCommentIds: atLast.map((comment) => comment.id) };
}

function newestTime(items: Comment[], fallback: string | null): string | null {
  return items.reduce<string | null>(
    (newest, item) => (newest === null || item.at > newest ? item.at : newest),
    fallback,
  );
}

function comparePullRequest(
  previous: PullRequestSnapshot | undefined,
  reading: PullRequestReading,
): Comparison {
  const snapshot: PullRequestSnapshot = {
    kind: "pullRequest",
    state: reading.state,
    head: reading.head,
    conflict: reading.conflict ?? previous?.conflict ?? null,
    checks: reading.checks,
    reviews: reading.reviews,
    ...commentCursor(reading.comments, previous),
  };
  if (previous === undefined) return { events: [], snapshot };
  const events: EventDraft[] = [];
  const transition = stateTransition(previous.state, snapshot.state);
  if (transition !== undefined) events.push({ type: "state", summary: transition });
  const newHead = snapshot.head !== previous.head;
  if (newHead) events.push({ type: "commits", summary: `new head ${snapshot.head.slice(0, 12)}` });
  events.push(...reviewEvents(previous.reviews, snapshot.reviews));
  events.push(...commentEvents(reading.comments, previous));
  events.push(...checkEvents(newHead ? NO_CHECKS : previous.checks, snapshot.checks));
  if (previous.conflict !== null && snapshot.conflict !== previous.conflict) {
    const summary = snapshot.conflict ? "a conflict appeared" : "the conflict cleared";
    events.push({ type: "mergeability", summary });
  }
  return { events, snapshot };
}

function stateTransition(from: PullRequestState, to: PullRequestState): string | undefined {
  if (from === to) return;
  if (to === "merged" || to === "closed") return to;
  if (from === "merged" || from === "closed") return "reopened";
  return to === "open" ? "ready for review" : "back to draft";
}

function reviewEvents(previous: Review[], current: Review[]): EventDraft[] {
  return current
    .filter((review) => {
      const before = previous.find((item) => item.author === review.author);
      return before === undefined || before.verdict !== review.verdict || before.at !== review.at;
    })
    .map((review) => ({ type: "review", summary: `${review.author}: ${review.verdict}` }));
}

// Settled: nothing pending and at least one check. Otherwise, the first failure.
function checkEvents(previous: CheckCounts, current: CheckCounts): EventDraft[] {
  const counts = `${current.passed} passed, ${current.failed} failed, ${current.pending} pending`;
  if (isSettled(current) && !isSettled(previous)) {
    return [{ type: "checks", summary: `settled: ${counts}` }];
  }
  if (current.failed > 0 && previous.failed === 0) {
    return [{ type: "checks", summary: `a check failed: ${counts}` }];
  }
  return [];
}

function isSettled(checks: CheckCounts): boolean {
  return checks.pending === 0 && checks.passed + checks.failed > 0;
}

function compareList(previous: ListSnapshot | undefined, reading: ListReading): Comparison {
  const snapshot: ListSnapshot = { kind: "list", entries: reading.entries };
  if (previous === undefined) return { events: [], snapshot };
  const isIn = (entries: ListEntry[], entry: ListEntry) =>
    entries.some((item) => item.id === entry.id);
  const entered = snapshot.entries.filter((entry) => !isIn(previous.entries, entry));
  const left = previous.entries.filter((entry) => !isIn(snapshot.entries, entry));
  return {
    events: [
      ...entered.map((entry) => ({ type: "entered", summary: `${entry.id} ${entry.title}` })),
      ...left.map((entry) => ({ type: "left", summary: `${entry.id} ${entry.title}` })),
    ],
    snapshot,
  };
}

function compareOutput(previous: OutputReading | undefined, reading: OutputReading): Comparison {
  if (previous === undefined || previous.text === reading.text) {
    return { events: [], snapshot: reading };
  }
  return {
    events: [{ type: "changed", summary: excerpt(previous.text, reading.text) }],
    snapshot: reading,
  };
}

// The added lines, then the removed ones, on one line: `+ new; - old`.
function excerpt(previous: string, current: string): string {
  const before = previous.split("\n");
  const after = current.split("\n");
  const lines = [
    ...lineDifference(after, before).map((line) => `+ ${line}`),
    ...lineDifference(before, after).map((line) => `- ${line}`),
  ];
  if (lines.length === 0) return "lines reordered";
  const kept = lines.slice(0, EXCERPT_MAX_LINES).join("; ");
  const cut = lines.length > EXCERPT_MAX_LINES || kept.length > EXCERPT_MAX_CHARACTERS;
  return cut ? `${kept.slice(0, EXCERPT_MAX_CHARACTERS)}…` : kept;
}

// The lines of `lines` that `other` lacks, each occurrence counted.
function lineDifference(lines: string[], other: string[]): string[] {
  const remaining = new Map<string, number>();
  for (const line of other) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  return lines.filter((line) => {
    const count = remaining.get(line) ?? 0;
    if (count === 0) return true;
    remaining.set(line, count - 1);
    return false;
  });
}

function compareMessage({ end }: MessageReading): Comparison {
  const snapshot: MessageSnapshot = { kind: "message" };
  return end === undefined ? { events: [], snapshot } : { events: [end], snapshot, ended: true };
}

// The baseline leaves the messages that are unread to the first poll, and holds the past reads.
function compareDiscussion(
  previous: DiscussionSnapshot | undefined,
  { unread, read, checkCommand, closed }: DiscussionReading,
): Comparison {
  const baseline: DiscussionSnapshot = {
    kind: "discussion",
    lastUnread: 0,
    lastRead: Math.max(0, ...read),
  };
  if (previous === undefined && closed === undefined) return { events: [], snapshot: baseline };
  const { lastUnread, lastRead } = previous ?? baseline;
  const events: EventDraft[] = [
    ...unread
      .filter((id) => id > lastUnread)
      .map((id) => ({
        type: "message",
        summary: `message ${id} is unread: \`${checkCommand}\` prints it`,
      })),
    ...read
      .filter((id) => id > lastRead)
      .map((id) => ({ type: "read", summary: `the other side has read message ${id}` })),
  ];
  const snapshot: DiscussionSnapshot = {
    kind: "discussion",
    lastUnread: Math.max(lastUnread, ...unread),
    lastRead: Math.max(lastRead, ...read),
  };
  if (closed === undefined) return { events, snapshot };
  return { events: [...events, { type: "closed", summary: closed }], snapshot, ended: true };
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// The `failing` event of a failed poll, once the count of consecutive failures reaches the
// threshold.
export function failureEvents(failures: number, message: string): EventDraft[] {
  if (failures !== FAILING_THRESHOLD) return [];
  return [{ type: "failing", summary: `${failures} consecutive failed polls: ${message}` }];
}
