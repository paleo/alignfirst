import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { AlignfirstHome } from "../alignfirst-home.js";
import type { CommandContext } from "../context.js";
import { ASSISTANT_MESSAGE_ERROR, parseCodeArgs, type SessionArgs } from "./code-args.js";
import type { CodeConfig } from "./code-config.js";
import type { RoleContext } from "./code-context.js";
import {
  launchTicket,
  loadMessage,
  prepareLaunch,
  selectModel,
  type SupervisedLaunch,
} from "./launch.js";
import { renderAuthenticationFailure } from "./login.js";
import { runOneShotAgent } from "./one-shot.js";
import type { SessionRecord } from "./session-file.js";
import { quoteUsageLimit } from "./usage-limit.js";

const PROBE_PROMPT = "hey";

// A probe that hangs would hold the wait for a usage limit.
const PROBE_TIMEOUT_MS = 5 * 60_000;

const PRIVATE_DIRECTORY_MODE = 0o700;

/** The first turn of a dispatcher session, with the options of `dispatcher run`. */
export interface FirstTurn {
  startPath: string;
  profile?: string;
  model?: string;
  effort?: string;
  message: string;
}

/** The profile and the model that a run gets. A usage limit refuses the two together. */
export interface RunTarget {
  /** Undefined for the built-in profile of the harness. */
  profile: string | undefined;
  /** Undefined for the default model of the harness. */
  model: string | undefined;
}

/**
 * The checks of the first turn of a dispatcher session that can run before anything is stored.
 * Returns what the turns of the session run on.
 */
export function checkTurnLaunch(ctx: CommandContext, turn: FirstTurn): RunTarget {
  const { startPath, ...options } = turn;
  const args = { ...options, noTicket: false };
  // A dispatcher has no ID before its first run, and the checks of a new session judge none.
  const supervised: SupervisedLaunch = { dispatcherId: "unassigned", turn: true };
  const { code } = prepareLaunch(assistantContextAt(ctx, startPath), args, supervised);
  return targetOf(args, code, undefined);
}

function targetOf(
  args: SessionArgs,
  code: CodeConfig,
  previous: SessionRecord | undefined,
): RunTarget {
  return { profile: code.profile ?? undefined, model: selectModel(args, code, previous) };
}

// The checks resolve the project of `cwd`, whatever the project that `ctx` has read.
function assistantContextAt(ctx: CommandContext, cwd: string): RoleContext {
  return {
    ...ctx,
    role: "assistant",
    cwd,
    layout: undefined,
    configSelection: undefined,
    projectConfig: undefined,
  };
}

/** What a probe found: the exit reason of its run, and the usage limit that refused it, if any. */
export interface LimitProbe {
  exitReason: string;
  /** The sentence of the usage limit, and nothing else of the error. */
  limit?: string;
  /** The reset that the harness announced, as an ISO date. */
  limitResetsAt?: string;
}

/**
 * Probes what a usage limit refused. One prompt goes to the same harness, profile and model, from
 * a private directory without a project: the run has no tool, no role in its prompt and no
 * session file.
 */
export async function probeLimit(ctx: CommandContext, target: RunTarget): Promise<LimitProbe> {
  const args = { ...target, noTicket: false, message: PROBE_PROMPT };
  const { code } = prepareLaunch({ ...ctx, role: "assistant" }, args);
  const result = await runOneShotAgent(ctx, {
    cwd: probeDirectory(ctx.alignfirstHome),
    prompt: PROBE_PROMPT,
    profile: { code, model: target.model },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  const { exitReason, limitResetsAt } = result;
  if (result.authRequired) {
    ctx.stderr.write(`${renderAuthenticationFailure(code, ctx.cwd).instructions}\n`);
  }
  return {
    exitReason,
    limit: quoteUsageLimit(result.result),
    limitResetsAt: limitResetsAt ?? undefined,
  };
}

// A harness applies the project settings of its directory, which may redirect its requests with
// the login of the account. Another local user could write them in a shared temporary directory.
function probeDirectory(alignfirstHome: AlignfirstHome): string {
  const dir = join(alignfirstHome.path, "probe");
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  return dir;
}

/** The dispatcher session that queues a run. */
export interface QueueingPlace {
  startPath: string;
  /** The profile of `dispatcher run`, which a new assistant gets by default. */
  profile: string | undefined;
}

/** A run that a dispatcher session queues, checked as far as its session allows. */
export interface QueuedRunRequest {
  ticket: string;
  /** The session to resume. Absent for a new assistant. */
  resume?: string;
  message: string;
  profile?: string;
  /** The profile that the run gets, given or not. Absent for the built-in one of the harness. */
  resolvedProfile?: string;
  model?: string;
  /** The model that the run gets, given or not. Absent for the default one of the harness. */
  resolvedModel?: string;
  effort?: string;
  meta?: string;
}

/**
 * The checks of a launch that hold in the session of the dispatcher. The executable model and the
 * launch guards wait for the run itself.
 */
export function checkQueuedRun(
  ctx: CommandContext,
  tokens: string[],
  place: QueueingPlace,
): QueuedRunRequest {
  const command = parseCodeArgs(tokens, ctx.form, "assistant");
  if (command.kind !== "session") throw new Error("Error: only a new or resumed run is queued.");
  const { args } = command;
  loadMessage(args, ctx.cwd);
  const { resume, message, profile, model, effort, meta } = args;
  if (message === undefined) throw new Error(ASSISTANT_MESSAGE_ERROR);
  const { code, resumed } = prepareLaunch(assistantContextAt(ctx, place.startPath), {
    ...args,
    profile: profile ?? (resume === undefined ? place.profile : undefined),
  });
  const ticket = queuedTicket(args, resumed?.previous);
  const target = targetOf(args, code, resumed?.previous);
  return {
    ticket,
    resume,
    message,
    profile,
    resolvedProfile: target.profile,
    model,
    resolvedModel: target.model,
    effort,
    meta,
  };
}

function queuedTicket(args: SessionArgs, previous: SessionRecord | undefined): string {
  const ticket = launchTicket(args, previous, "assistant");
  if (ticket !== undefined) return ticket;
  throw new Error(
    args.resume === undefined
      ? "Error: --ticket is required: a dispatcher starts each assistant on a ticket."
      : `Error: session ${args.resume} has no recorded ticket: a dispatcher resumes an assistant on a ticket.`,
  );
}
