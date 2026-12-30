// The two ends of a message: the address that a target option names, and what is known of the sender.
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { type ActivityRecord, listActivity } from "../activity.js";
import type { AlignfirstHome } from "../alignfirst-home.js";
import {
  agentIdentityKey,
  assistantIdentityKey,
  dispatcherSessionId,
  isAssistantIdentityKey,
  resolveCallerIdentity,
} from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import {
  currentSessionPath,
  readCompletion,
  type SessionFrontmatter,
} from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import {
  type DispatcherRow,
  findDispatcher,
  listDispatchers,
  readDispatcher,
} from "../dispatcher/dispatcher-store.js";
import { supervisorPid } from "../dispatcher/start-place.js";
import { errorMessage } from "../errors.js";
import { findMainWorktree } from "../git.js";
import { CODING_AGENT_IDS } from "../harness/registry.js";
import { escapeControlCharacters } from "../project/format.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  type DiscussionRow,
  type MessageRow,
  type MessageSource,
  otherSide,
  readDiscussion,
  readMessage,
} from "./message-store.js";

const ASSISTANT_PREFIX = assistantIdentityKey("");
const AGENT_PREFIX = agentIdentityKey("");
const ADDRESS_PATTERN = new RegExp(
  `^(?:${ASSISTANT_PREFIX}|${AGENT_PREFIX}|(?:${CODING_AGENT_IDS.join("|")}):)\\S+$`,
);

/** The target option of `message send`, with its value. */
export type TargetOption =
  | { kind: "dispatcher"; path: string }
  | { kind: "ticket"; ticket: string }
  | { kind: "agent"; sessionFile: string }
  | { kind: "to"; address: string }
  | { kind: "reply"; id: number }
  | { kind: "discussion"; id: number };

export interface MessageTarget {
  address: string;
  /** The dispatcher that has this address. */
  dispatcher: DispatcherRow | undefined;
  /** The message that a reply answers. */
  replyTo?: MessageRow;
}

/** The address of the caller, or an error that says it has none. */
export function requireAddress(ctx: CommandContext): string {
  const identity = resolveCallerIdentity(ctx.env);
  if (identity !== undefined) return identity.key;
  throw new CliError(
    "Error: this caller has no address: it runs in no agent session that the CLI can identify. " +
      "It can send a message, and receives none.",
  );
}

export function resolveSource(ctx: CommandContext): MessageSource {
  const identity = resolveCallerIdentity(ctx.env);
  const address = identity?.key;
  return {
    kind: dispatcherSessionId(ctx.env) === undefined ? (identity?.kind ?? "none") : "dispatcher",
    address,
    project: findMainWorktree(ctx.cwd),
    ticket:
      address === undefined
        ? undefined
        : (findRun(ctx.alignfirstHome, address)?.ticket ?? undefined),
  };
}

/** The live run that has this address, an assistant's or an agent's. */
export function findRun(
  alignfirstHome: AlignfirstHome,
  address: string,
): ActivityRecord | undefined {
  return listActivity(alignfirstHome).find((record) => runAddress(record) === address);
}

function runAddress({ kind, assistantId, agentId }: ActivityRecord): string | undefined {
  if (kind === "assistant") return assistantId ? assistantIdentityKey(assistantId) : undefined;
  // The record of an older release has no agent ID.
  if (kind === "agent") return agentId ? agentIdentityKey(agentId) : undefined;
}

/**
 * Whether the session of this address reads its messages whatever the setting `awareness`. A
 * dispatcher gets them from its supervisor. Any other non-interactive assistant checks them, and so
 * does a running agent that it launched.
 */
export function readsWhateverSetting(
  alignfirstHome: AlignfirstHome,
  database: SqliteDatabase,
  address: string,
): boolean {
  if (isAssistantIdentityKey(address)) return true;
  if (!address.startsWith(AGENT_PREFIX)) return false;
  const owner = findRun(alignfirstHome, address)?.owner ?? undefined;
  return (
    owner !== undefined &&
    isAssistantIdentityKey(owner) &&
    findDispatcherOf(database, owner) === undefined
  );
}

/** An address that only a run started by the CLI has: the live registry tells whether it runs. */
export function isRunAddress(address: string): boolean {
  return isAssistantIdentityKey(address) || address.startsWith(AGENT_PREFIX);
}

export function resolveTarget(
  ctx: CommandContext,
  database: SqliteDatabase,
  option: TargetOption,
): MessageTarget {
  switch (option.kind) {
    case "dispatcher":
      return dispatcherTarget(ctx, database, option.path);
    case "ticket":
      return toTarget(database, findAssistantAddress(ctx, option.ticket));
    case "agent":
      return toTarget(database, findAgentAddress(ctx, option.sessionFile));
    case "to":
      assertAddress(option.address);
      return toTarget(database, option.address);
    case "reply":
      return replyTarget(ctx, database, option.id);
    case "discussion":
      return toTarget(database, findOtherSide(ctx, database, option.id));
  }
}

function toTarget(database: SqliteDatabase, address: string): MessageTarget {
  return { address, dispatcher: findDispatcherOf(database, address) };
}

/** The dispatcher that has this address. */
export function findDispatcherOf(
  database: SqliteDatabase,
  address: string,
): DispatcherRow | undefined {
  if (!isAssistantIdentityKey(address)) return;
  return readDispatcher(database, address.slice(ASSISTANT_PREFIX.length));
}

function dispatcherTarget(
  ctx: CommandContext,
  database: SqliteDatabase,
  path: string,
): MessageTarget {
  const directory = resolve(ctx.cwd, path);
  const startPath = isDirectory(directory) ? findMainWorktree(directory) : undefined;
  const dispatcher = startPath === undefined ? undefined : findDispatcher(database, startPath);
  if (dispatcher !== undefined) return { address: assistantIdentityKey(dispatcher.id), dispatcher };
  const known = listDispatchers(database).map(
    ({ id, startPath: place }) =>
      `  ${id}  ${place}  supervisor ${supervisorPid(ctx.alignfirstHome, id) === undefined ? "not running" : "running"}`,
  );
  throw new CliError(
    [
      `Error: no dispatcher ever ran in ${startPath ?? directory}.`,
      known.length === 0 ? "The store holds no dispatcher." : "The dispatchers of the store:",
      ...known,
    ].join("\n"),
  );
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

// A ticket ID repeats across the projects of an AlignFirst home: a dispatcher reaches the assistants
// that it started, and no other.
function findAssistantAddress(ctx: CommandContext, ticket: string): string {
  const dispatcherId = dispatcherSessionId(ctx.env);
  const owner = dispatcherId === undefined ? undefined : assistantIdentityKey(dispatcherId);
  const matches = listActivity(ctx.alignfirstHome).flatMap((record) => {
    if (record.kind !== "assistant" || record.ticket !== ticket) return [];
    if (owner !== undefined && record.owner !== owner) return [];
    const address = runAddress(record);
    return address === undefined ? [] : [{ ...record, address }];
  });
  if (matches.length === 1) return matches[0].address;
  if (matches.length === 0) {
    const assistant =
      owner === undefined ? "non-interactive assistant" : "assistant of this dispatcher";
    throw new CliError(`Error: no ${assistant} runs on the ticket ${ticket}.`);
  }
  throw new CliError(
    [
      `Error: ${matches.length} assistants run on the ticket ${ticket}. Select one with --to <address>:`,
      ...matches.map(
        ({ address, cwd, startedAt }) =>
          `  ${address}  ${escapeControlCharacters(cwd)}  started ${startedAt}`,
      ),
    ].join("\n"),
  );
}

function findAgentAddress(ctx: CommandContext, sessionFile: string): string {
  const { role, status, agentId } = readSessionFile(resolve(ctx.cwd, sessionFile), sessionFile);
  if (role !== "agent") {
    throw new CliError(`Error: ${sessionFile} records an assistant, not a coding agent.`);
  }
  if (status !== "running") throw new CliError(`Error: the run of ${sessionFile} has ended.`);
  if (agentId === null) {
    throw new CliError(
      `Error: ${sessionFile} has no agent ID: an older release of the CLI started this run, and no message can reach it.`,
    );
  }
  const address = agentIdentityKey(agentId);
  if (findRun(ctx.alignfirstHome, address) !== undefined) return address;
  throw new CliError(
    `Error: the run of ${sessionFile} has ended: this machine runs no ${address}.`,
  );
}

function readSessionFile(path: string, given: string): SessionFrontmatter {
  try {
    return readCompletion(currentSessionPath(path)).frontmatter;
  } catch (error) {
    throw new CliError(`Error: ${given} is no readable session file: ${errorMessage(error)}`);
  }
}

function assertAddress(address: string): void {
  if (ADDRESS_PATTERN.test(address)) return;
  throw new CliError(
    `Error: "${address}" is no address. An address is assistant:<id>, agent:<id> or ` +
      `<harness>:<session id>, where the harness is ${CODING_AGENT_IDS.join(", ")}.`,
  );
}

function replyTarget(ctx: CommandContext, database: SqliteDatabase, id: number): MessageTarget {
  const replyTo = readMessage(database, id);
  if (replyTo === undefined) throw new CliError(`Error: no message ${id}.`);
  if (replyTo.target !== requireAddress(ctx)) {
    throw new CliError(
      `Error: the message ${id} was sent to ${replyTo.target}, not to this session.`,
    );
  }
  const { address } = replyTo.source;
  if (address === undefined) {
    throw new CliError(
      `Error: the sender of the message ${id} has no address: no reply reaches it.`,
    );
  }
  return { ...toTarget(database, address), replyTo };
}

function findOtherSide(ctx: CommandContext, database: SqliteDatabase, id: number): string {
  const other = otherSide(requireDiscussion(database, id), requireAddress(ctx));
  if (other !== undefined) return other;
  throw notASide(id);
}

export function requireDiscussion(database: SqliteDatabase, id: number): DiscussionRow {
  const discussion = readDiscussion(database, id);
  if (discussion !== undefined) return discussion;
  throw new CliError(`Error: no discussion ${id}.`);
}

export function notASide(discussionId: number): CliError {
  return new CliError(`Error: this session is no side of the discussion ${discussionId}.`);
}
