import { escapeControlCharacters } from "../project/format.js";
import {
  DISCUSSION_IDLE_MS,
  type DiscussionClosure,
  discussionClosure,
  type InboxMessage,
  type MessageSource,
  type SourceKind,
} from "./message-store.js";

const SOURCE_WORDS: Readonly<Record<Exclude<SourceKind, "none">, string>> = {
  dispatcher: "a dispatcher",
  assistant: "a non-interactive assistant",
  agent: "a coding agent",
  session: "an interactive session",
};

export interface RenderOptions {
  /** The command form of the CLI. */
  form: string;
  now: Date;
  /** Prints how to be woken at the next messages of a discussion. A dispatcher turn omits it. */
  watchCommands: boolean;
}

/** A message as its target reads it: a header, then the text. Its first line gives the source. */
export function renderMessage(
  { message, discussion }: InboxMessage,
  { form, now, watchCommands }: RenderOptions,
): string {
  const { id, source, body, replyTo, createdAt } = message;
  const lines = [
    `--- Message ${id}, ${createdAt.toISOString()}, from ${describeSource(source)} ---`,
  ];
  if (replyTo !== undefined) lines.push(`Answers your message ${replyTo}.`);
  const reply = `\`${form} message send --reply-to ${id}\``;
  if (discussion === undefined) {
    if (source.address !== undefined) lines.push(`If it asks something, answer with ${reply}.`);
  } else if (discussionClosure(discussion, now) === undefined) {
    lines.push(
      `Discussion ${discussion.id}, open. Answer with \`${form} message send --discussion ${discussion.id}\`.`,
    );
    if (watchCommands) lines.push(describeDiscussionWatch(form, discussion.id));
  } else {
    lines.push(`Discussion ${discussion.id}, closed. Answer with ${reply}.`);
  }
  return `${lines.join("\n")}\n\n${body.trimEnd()}`;
}

/** The sender in words. Its environment gave each value: nothing here is verified. */
export function describeSource({ kind, address, project, ticket }: MessageSource): string {
  const sender =
    kind === "none" || address === undefined
      ? "a sender without an agent session (a terminal, a cron or OpenClaw)"
      : `${SOURCE_WORDS[kind]}, ${address}`;
  const details = [
    ...(project === undefined ? [] : [`project ${project}`]),
    ...(ticket === undefined ? [] : [`ticket ${ticket}`]),
  ];
  return escapeControlCharacters([sender, ...details].join(", "));
}

/** A closure as the side that faces `other` reads it. */
export function describeClosure(
  discussionId: number,
  other: string,
  { by }: DiscussionClosure,
): string {
  return `Discussion ${discussionId} with ${escapeControlCharacters(other)} is closed: ${describeCause(by, other)}.`;
}

function describeCause(by: string | undefined, other: string): string {
  if (by === undefined) {
    return `${DISCUSSION_IDLE_MS / 60_000} minutes have passed without a message`;
  }
  return by === other ? "that side closed it" : "this side closed it";
}

export function describeDiscussionWatch(form: string, discussionId: number): string {
  return (
    `To be woken at its next messages, run \`${form} watch add discussion ${discussionId}\` once, ` +
    `then \`${form} watch next\` in the background.`
  );
}
