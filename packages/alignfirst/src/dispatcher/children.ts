import { installedCliCommand } from "@alignfirst/workspace";
import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import type { AlignfirstHome } from "../alignfirst-home.js";
import { CliError } from "../cli-error.js";
import { runSupervisedAssistant } from "../code/code-cli.js";
import { readMachineId } from "../code/machine-id.js";
import {
  currentSessionPath,
  type ReconciledSession,
  reconcileSessionFile,
} from "../code/session-file.js";
import { type LimitProbe, probeLimit, type RunTarget } from "../code/supervised-launch.js";
import type { CommandContext } from "../context.js";
import { installedCliInvocation } from "../installed-cli.js";
import { asString, isRecord } from "../json-value.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { readRun, readSession, type SessionRow } from "./dispatcher-store.js";

/** Exceeds the grace that a run of the engine gives its agent. */
export const CHILD_STOP_GRACE_MS = 20_000;
// The terminal signals then reach the supervisor alone, which stops its children itself.
const DETACH_CHILD = process.platform !== "win32";
const MAX_OUTPUT_CHARACTERS = 8_000;

export interface SupervisedChild {
  /** Settles once the process has closed. It never rejects. */
  ended: Promise<ChildEnd>;
  signal(name: NodeJS.Signals): void;
}

export interface ChildEnd {
  /** `128 + signal` after a termination. */
  exitCode: number;
  /** The start of the child's stdout. */
  stdout: string;
  /** The end of the child's stderr: the diagnostic of a launch that the engine refused. */
  stderr: string;
  /** Undefined for a refused launch, which leaves no session file. */
  session: ReconciledSession | undefined;
}

/** The options of `dispatcher run` that select what a new dispatcher session runs on. */
export interface TurnOptions {
  profile?: string;
  model?: string;
  effort?: string;
}

/** What a turn of a dispatcher session runs on. */
export interface TurnTarget {
  /** The row of the dispatcher session. */
  sessionRowId: number;
  options: TurnOptions;
}

export interface TurnLaunch extends TurnTarget {
  message: string;
}

/** A turn: a run of the engine with the dispatcher role. */
export function spawnTurn(
  ctx: CommandContext,
  startPath: string,
  { message, ...target }: TurnLaunch,
): SupervisedChild {
  return spawnChild(ctx, startPath, { args: ["__turn", ...targetArgs(target)], input: message });
}

function targetArgs({ sessionRowId, options }: TurnTarget): string[] {
  const { profile, model, effort } = options;
  return ["--session", String(sessionRowId), ...optionArgs({ profile, model, effort })];
}

function optionArgs(options: Record<string, string | undefined>): string[] {
  return Object.entries(options).flatMap(([name, value]) =>
    value === undefined ? [] : [`--${name}=${value}`],
  );
}

/** A probe of what a usage limit refused. `readProbe` gives what it found. */
export function spawnProbe(
  ctx: CommandContext,
  startPath: string,
  { profile, model }: RunTarget,
): SupervisedChild {
  return spawnChild(ctx, startPath, { args: ["__probe", ...optionArgs({ profile, model })] });
}

/** A run of an assistant on a ticket. `onSessionFile` receives the absolute path that it prints. */
export function spawnAssistantRun(
  ctx: CommandContext,
  startPath: string,
  runId: number,
  onSessionFile: (path: string) => void,
): SupervisedChild {
  return spawnChild(ctx, startPath, {
    args: ["__assistant", "--run", String(runId)],
    onSessionFile,
  });
}

interface ChildLaunch {
  args: string[];
  /** Written to stdin. */
  input?: string;
  onSessionFile?: (path: string) => void;
}

function spawnChild(ctx: CommandContext, startPath: string, launch: ChildLaunch): SupervisedChild {
  const { input } = launch;
  const command = installedCliCommand(installedCliInvocation(ctx), ["dispatcher", ...launch.args]);
  const child = spawn(command.executable, command.args, {
    cwd: startPath,
    env: ctx.env,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    detached: DETACH_CHILD,
  });
  // A child that a check refuses exits before it reads its input: its exit tells why.
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
  return {
    ended: observeEnd(ctx, startPath, child, launch.onSessionFile),
    signal: (name) => {
      child.kill(name);
    },
  };
}

function observeEnd(
  ctx: CommandContext,
  startPath: string,
  child: ChildProcess,
  onSessionFile?: (path: string) => void,
): Promise<ChildEnd> {
  let stdout = "";
  let sessionFile: string | undefined;
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout = `${stdout}${chunk}`.slice(0, MAX_OUTPUT_CHARACTERS);
    if (sessionFile !== undefined) return;
    const printed = /^Session file: (.+)\n/m.exec(stdout)?.[1];
    if (printed === undefined) return;
    sessionFile = resolve(startPath, printed);
    onSessionFile?.(sessionFile);
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-MAX_OUTPUT_CHARACTERS);
  });
  return new Promise((settle) => {
    // Also emitted for a signal that could not be sent: the child then still runs.
    child.on("error", (error) => {
      if (child.pid === undefined)
        settle({ exitCode: 1, stdout, stderr: error.message, session: undefined });
    });
    child.on("close", (code, signal) => {
      settle({
        exitCode: code ?? (signal === null ? 1 : 128 + constants.signals[signal]),
        stdout,
        stderr,
        session:
          sessionFile === undefined ? undefined : readChildSession(ctx.alignfirstHome, sessionFile),
      });
    });
  });
}

/** The record of a child from the path it printed, sealed when its process is gone. */
export function readChildSession(
  alignfirstHome: AlignfirstHome,
  sessionFile: string,
): ReconciledSession | undefined {
  try {
    return reconcileSessionFile(currentSessionPath(sessionFile), readMachineId(alignfirstHome));
  } catch {
    // Removed or edited by hand.
    return;
  }
}

/** What a probe printed. Undefined when it ended before it could tell. */
export function readProbe({ stdout }: ChildEnd): LimitProbe | undefined {
  let printed: unknown;
  try {
    printed = JSON.parse(stdout);
  } catch {
    return;
  }
  if (!isRecord(printed)) return;
  const exitReason = asString(printed.exitReason);
  if (exitReason === undefined) return;
  return {
    exitReason,
    limit: asString(printed.limit),
    limitResetsAt: asString(printed.limitResetsAt),
  };
}

/** `dispatcher __turn`: the message of the turn comes on stdin. */
export async function runTurnChild(ctx: CommandContext, args: string[]): Promise<number> {
  const { session, options } = await readTurnTarget(ctx, args);
  return runSupervisedAssistant(
    ctx,
    {
      ...options,
      resume: session.sessionId,
      noTicket: false,
      message: await readInput(ctx),
      quiet: true,
    },
    { dispatcherId: session.dispatcherId, turn: true },
  );
}

/** `dispatcher __probe`: prints what it found as one JSON line. */
export async function runProbeChild(ctx: CommandContext, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { profile: { type: "string" }, model: { type: "string" } },
    strict: true,
  });
  const probe = await probeLimit(ctx, { profile: values.profile, model: values.model });
  ctx.stdout.write(`${JSON.stringify(probe)}\n`);
  return probe.exitReason === "completed" ? 0 : 1;
}

interface StoredTurnTarget {
  session: SessionRow;
  options: TurnOptions;
}

async function readTurnTarget(ctx: CommandContext, args: string[]): Promise<StoredTurnTarget> {
  const { values } = parseArgs({
    args,
    options: {
      session: { type: "string" },
      profile: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
    },
    strict: true,
  });
  const { session: rowId, ...options } = values;
  const session = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    requireSession(database, rowId),
  );
  return { session, options };
}

// `--message-file -` reads stdin at once, and fails when the message has not arrived in full.
async function readInput(ctx: CommandContext): Promise<string> {
  ctx.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of ctx.stdin) text += chunk;
  return text;
}

/** `dispatcher __assistant`: the run is described by its row. */
export async function runAssistantChild(ctx: CommandContext, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { run: { type: "string" } }, strict: true });
  const { run, session } = await withStoreDatabase(ctx.alignfirstHome, (database) => {
    const found = readRun(database, Number(values.run));
    if (found === undefined)
      throw new CliError(`Error: the assistant store holds no run ${values.run}.`);
    return { run: found, session: requireSession(database, found.dispatcherSessionId) };
  });
  const { assistantSessionId, model, effort, meta } = run;
  return runSupervisedAssistant(
    ctx,
    {
      ...(assistantSessionId === undefined
        ? { ticket: run.ticket, profile: run.profile ?? session.profile }
        : { resume: assistantSessionId, profile: run.profile }),
      model,
      effort,
      meta,
      noTicket: false,
      message: run.prompt,
      quiet: true,
    },
    { dispatcherId: session.dispatcherId, turn: false },
  );
}

function requireSession(database: SqliteDatabase, id: number | string | undefined): SessionRow {
  const session = readSession(database, Number(id));
  if (session !== undefined) return session;
  throw new CliError(`Error: the assistant store holds no dispatcher session ${id}.`);
}
