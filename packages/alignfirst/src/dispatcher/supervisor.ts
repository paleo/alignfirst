import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

import { openActivity } from "../activity.js";
import type { DispatcherSettings } from "../assistant/dispatcher-settings.js";
import { assistantIdentityKey, resolveCallerIdentity } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import { checkTurnLaunch } from "../code/code-cli.js";
import type { ReconciledSession } from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { displayPath, formatLocalTimestamp } from "../format.js";
import { acquirePidLock, type PidLock } from "../pid-lock.js";
import { inTransaction, withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  formatWatchEvent,
  lockWatchOwner,
  pollWatches,
  takePendingEvents,
} from "../watch/watch-next.js";
import {
  CHILD_STOP_GRACE_MS,
  type ChildEnd,
  spawnAssistantRun,
  spawnTurn,
  type SupervisedChild,
} from "./children.js";
import { repairCrash } from "./crash-repair.js";
import {
  addEvent,
  type EndReason,
  endRun,
  endSession,
  ensureDispatcher,
  type EventRow,
  findLastSession,
  findOpenSession,
  listLatestLoopRuns,
  listLoopSessions,
  listPendingEvents,
  listRunsInPhase,
  openSession,
  pruneDispatchers,
  readSession,
  recordTurn,
  type RunRow,
  type SessionRow,
  setRunSessionFile,
  startRun,
} from "./dispatcher-store.js";
import { dispatcherLockPath, requireStartPath, startPlaceSettings } from "./start-place.js";
import { describeEvent } from "./status.js";
import {
  composeTurnMessage,
  describeFailure,
  describeRunEnd,
  NO_REQUEST,
  readOutcome,
  readReport,
} from "./turn-message.js";
import {
  describeRetry,
  outlastsSession,
  retryAfter,
  toTurnFailure,
  type TurnFailure,
  type TurnRetry,
  waitedForLimit,
} from "./turn-retry.js";

const TICK_MS = 1000;
// The limit of a session whose harness gives no context size.
const MAX_UNMEASURED_TURNS = 30;
const TERMINATION_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export interface RunOptions {
  profile?: string;
  model?: string;
  effort?: string;
  message?: string;
}

interface Supervisor {
  ctx: CommandContext;
  options: RunOptions;
  settings: DispatcherSettings;
  startPath: string;
  database: SqliteDatabase;
  dispatcherId: string;
  /** The caller identity key of the dispatcher, which owns its watches and its assistants. */
  owner: string;
  /** Each running child, with the handling of its end. */
  children: Map<SupervisedChild, Promise<void>>;
  turnRunning: boolean;
  /** A turn has succeeded since the start. */
  turnSucceeded: boolean;
  /** The failed turns since the last success, oldest first. */
  failures: TurnFailure[];
  /** The next or running retry of a failed turn. */
  retry?: AwaitedRetry;
  /** The harness compacted the context of the open session. */
  contextCompacted: boolean;
  /** The running poll round. */
  round?: Promise<void>;
  polled: boolean;
  /** The last failure of a poll round, printed once. */
  watchProblem?: string;
  /** The number of the last event printed. */
  lastEvent: number;
  /** Set once, by the first cause of the end. */
  end?: SupervisorEnd;
  /** Aborted with `end`. */
  ending: AbortController;
  /** The terminal is gone: a write to it would fail. */
  hungUp: boolean;
}

interface AwaitedRetry extends TurnRetry {
  /** The last event pending at the failure. */
  lastEvent: number;
}

interface SupervisorEnd {
  reason: Exclude<EndReason, "context">;
  exitCode: number;
  /** The final report of the dispatcher. */
  report?: string;
}

export async function runSupervisor(ctx: CommandContext, options: RunOptions): Promise<number> {
  const startPath = requireStartPath(ctx.cwd);
  const settings = startPlaceSettings(ctx, startPath);
  // Before the store: a refused launch must leave nothing behind.
  checkTurnLaunch(ctx, { ...options, startPath, message: options.message ?? NO_REQUEST });
  return withStoreDatabase(ctx.home, async (database) => {
    const { id: dispatcherId } = ensureDispatcher(database, startPath);
    const lock = lockDispatcher(ctx.home, dispatcherId, startPath);
    try {
      return await supervise({
        ctx,
        options,
        settings,
        startPath,
        database,
        dispatcherId,
        owner: assistantIdentityKey(dispatcherId),
        children: new Map(),
        turnRunning: false,
        turnSucceeded: false,
        failures: [],
        contextCompacted: false,
        polled: false,
        lastEvent: 0,
        ending: new AbortController(),
        hungUp: false,
      });
    } finally {
      lock.release();
    }
  });
}

function lockDispatcher(home: string, dispatcherId: string, startPath: string): PidLock {
  const lock = acquirePidLock(dispatcherLockPath(home, dispatcherId));
  if (lock.kind === "acquired") return lock;
  throw new CliError(
    `Error: a dispatcher already runs in ${startPath} (pid ${lock.pid ?? "unknown"}).`,
  );
}

async function supervise(supervisor: Supervisor): Promise<number> {
  const { ctx, database, owner } = supervisor;
  pruneDispatchers(database);
  await repairCrash(supervisor);
  const newLoop = queueOpening(supervisor);
  const watchLock = lockWatchOwner(ctx.home, owner);
  const closeActivities = openActivities(supervisor);
  const stopGuard = guardSignals(supervisor);
  try {
    printStart(supervisor, newLoop);
    await runCycle(supervisor);
    return await endSupervisor(supervisor);
  } finally {
    stopGuard();
    closeActivities();
    watchLock.release();
  }
}

/**
 * Queues the given message, or tells a new loop that it has none. A message may already wait: one
 * that `dispatcher send` left, or the opening of a start whose first turn failed, which the user may
 * repeat. Returns whether the loop is new.
 */
function queueOpening({ database, dispatcherId, options }: Supervisor): boolean {
  const last = findLastSession(database, dispatcherId);
  const newLoop = last === undefined || last.endReason === "done";
  const { message } = options;
  const waiting = listPendingEvents(database, dispatcherId).filter(
    ({ kind }) => kind === "message",
  );
  if (message !== undefined) {
    if (!waiting.some(({ body }) => body === message))
      addEvent(database, dispatcherId, "message", message);
  } else if (newLoop && waiting.length === 0) {
    addEvent(database, dispatcherId, "message", NO_REQUEST);
  }
  return newLoop;
}

// `assistant tree` shows the dispatcher between its turns too, and its polling.
function openActivities({ ctx, startPath, dispatcherId, owner }: Supervisor): () => void {
  const place = { cwd: startPath, ticket: null, sessionFile: null };
  const activities = [
    openActivity(ctx.home, {
      ...place,
      kind: "assistant",
      owner: resolveCallerIdentity(ctx.env)?.key ?? null,
      assistantId: dispatcherId,
    }),
    openActivity(ctx.home, { ...place, kind: "watch", owner, assistantId: null }),
  ];
  return () => {
    for (const activity of activities) activity.close();
  };
}

// The first signal starts the end. A second Ctrl+C makes each child force-quit its agent; any other
// repeated signal is ignored.
function guardSignals(supervisor: Supervisor): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    if (signal === "SIGHUP") supervisor.hungUp = true;
    if (supervisor.end === undefined) {
      print(supervisor, `${signal} received: stopping the turn and the assistants`);
      requestEnd(supervisor, { reason: "stopped", exitCode: 128 + constants.signals[signal] });
    } else if (signal === "SIGINT") signalChildren(supervisor, "SIGINT");
  };
  for (const signal of TERMINATION_SIGNALS) process.on(signal, onSignal);
  return () => {
    for (const signal of TERMINATION_SIGNALS) process.off(signal, onSignal);
  };
}

function requestEnd(supervisor: Supervisor, end: SupervisorEnd): void {
  if (supervisor.end !== undefined) return;
  supervisor.end = end;
  supervisor.ending.abort();
}

function signalChildren({ children }: Supervisor, signal: NodeJS.Signals): void {
  for (const child of children.keys()) child.signal(signal);
}

function printStart(supervisor: Supervisor, newLoop: boolean): void {
  const { database, dispatcherId, startPath } = supervisor;
  const pending = listPendingEvents(database, dispatcherId).length;
  print(
    supervisor,
    `dispatcher ${dispatcherId} of ${startPath}: ${newLoop ? "new loop" : "continued loop"}, ` +
      `pending events: ${pending}`,
  );
}

function print({ ctx, hungUp }: Supervisor, line: string): void {
  if (!hungUp) ctx.stdout.write(`${formatLocalTimestamp(new Date())} ${line}\n`);
}

async function runCycle(supervisor: Supervisor): Promise<void> {
  const { signal } = supervisor.ending;
  while (!signal.aborted) {
    attempt(supervisor, () => {
      startQueuedRuns(supervisor);
      startPollRound(supervisor);
      startTurnOnEvents(supervisor);
    });
    // The end interrupts the pause.
    await sleep(TICK_MS, undefined, { signal }).catch(() => {});
  }
}

// An action outside the main flow has no caller to fail: its error ends the supervisor.
function attempt(supervisor: Supervisor, action: () => void): void {
  try {
    action();
  } catch (error) {
    print(supervisor, `error: ${errorMessage(error)}`);
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
  }
}

function startQueuedRuns(supervisor: Supervisor): void {
  const { ctx, startPath, database, dispatcherId, settings } = supervisor;
  const startable = selectStartable(
    listRunsInPhase(database, dispatcherId, "queued"),
    listRunsInPhase(database, dispatcherId, "running"),
    settings.maxParallelAssistants,
  );
  for (const run of startable) {
    // Before the spawn: a crash in between must not leave a started run in the queue.
    startRun(database, run.id);
    const child = spawnAssistantRun(ctx, startPath, run.id, (path) => {
      attempt(supervisor, () => setRunSessionFile(database, run.id, path));
    });
    follow(supervisor, child, (end) => finishRun(supervisor, run, end));
    print(supervisor, `run ${run.id} started on ticket ${run.ticket}`);
  }
}

/** The queued runs to start now, in order, within the limit and one per assistant session. */
export function selectStartable(
  queued: RunRow[],
  running: RunRow[],
  limit: number | undefined,
): RunRow[] {
  const selected: RunRow[] = [];
  const busySessions = new Set(running.flatMap((run) => run.assistantSessionId ?? []));
  for (const run of queued) {
    if (limit !== undefined && running.length + selected.length >= limit) break;
    const { assistantSessionId } = run;
    if (assistantSessionId !== undefined) {
      if (busySessions.has(assistantSessionId)) continue;
      busySessions.add(assistantSessionId);
    }
    selected.push(run);
  }
  return selected;
}

function follow(
  supervisor: Supervisor,
  child: SupervisedChild,
  onEnd: (end: ChildEnd) => void,
): void {
  const handled = child.ended.then((end) => {
    supervisor.children.delete(child);
    attempt(supervisor, () => onEnd(end));
  });
  supervisor.children.set(child, handled);
}

function finishRun(supervisor: Supervisor, run: RunRow, { session, stderr }: ChildEnd): void {
  const { ctx, startPath, database, dispatcherId } = supervisor;
  const stopped = supervisor.end !== undefined;
  const end = describeRunEnd({ form: ctx.form, startPath, run, session, stderr, stopped });
  endRun(database, dispatcherId, run.id, end);
  // The cycle no longer prints the events.
  if (stopped) printNewEvents(supervisor, listPendingEvents(database, dispatcherId));
}

function printNewEvents(supervisor: Supervisor, pending: EventRow[]): void {
  for (const event of pending) {
    if (event.id <= supervisor.lastEvent) continue;
    supervisor.lastEvent = event.id;
    print(supervisor, `event ${describeEvent(event)}`);
  }
}

function startPollRound(supervisor: Supervisor): void {
  if (supervisor.round !== undefined) return;
  const all = !supervisor.polled;
  supervisor.polled = true;
  supervisor.round = pollRound(supervisor, all)
    .then(() => {
      supervisor.watchProblem = undefined;
    })
    .catch((error) => {
      // Such as a record edited by hand: the assistants must not pay for it.
      const problem = errorMessage(error);
      if (problem !== supervisor.watchProblem) print(supervisor, `watches: ${problem}`);
      supervisor.watchProblem = problem;
    })
    .finally(() => {
      supervisor.round = undefined;
    });
}

async function pollRound(supervisor: Supervisor, all: boolean): Promise<void> {
  const { ctx, database, dispatcherId, owner } = supervisor;
  const { signal } = supervisor.ending;
  await pollWatches(ctx, owner, { all, signal });
  if (signal.aborted) return;
  await takePendingEvents(ctx.home, owner, (events) => {
    inTransaction(database, () => {
      for (const event of events) {
        addEvent(database, dispatcherId, "watch", formatWatchEvent(event));
      }
    });
  });
}

function startTurnOnEvents(supervisor: Supervisor): void {
  const { ctx, options, startPath, database, dispatcherId, retry } = supervisor;
  const pending = listPendingEvents(database, dispatcherId);
  printNewEvents(supervisor, pending);
  if (supervisor.turnRunning || pending.length === 0) return;
  if (retry !== undefined && !isDue(retry, pending)) return;
  const session = sessionOfNextTurn(supervisor);
  const child = spawnTurn(ctx, startPath, {
    sessionRowId: session.id,
    message: composeTurnMessage({
      form: ctx.form,
      continued: session.turns === 0 && loopHasBegun(supervisor),
      retried: retry !== undefined,
      limitLifted: waitedForLimit(supervisor.failures),
      pending,
    }),
    options: session.sessionId === undefined ? options : {},
  });
  supervisor.turnRunning = true;
  follow(supervisor, child, (end) => finishTurn(supervisor, session, pending, end));
  print(supervisor, `${nameTurn(session)} started, events: ${pending.length}`);
}

// A message of the user starts the retry at once: it may tell that the cause is repaired.
function isDue({ dueAt, lastEvent }: AwaitedRetry, pending: EventRow[]): boolean {
  return (
    Date.now() >= dueAt.getTime() ||
    pending.some(({ id, kind }) => kind === "message" && id > lastEvent)
  );
}

// A session whose only turn failed began nothing, unless that turn queued a run.
function loopHasBegun({ database, dispatcherId }: Supervisor): boolean {
  return (
    listLoopSessions(database, dispatcherId).some(({ turns }) => turns > 0) ||
    listLatestLoopRuns(database, dispatcherId).length > 0
  );
}

function sessionOfNextTurn(supervisor: Supervisor): SessionRow {
  const { options, database, dispatcherId } = supervisor;
  const open = findOpenSession(database, dispatcherId);
  if (open !== undefined) {
    if (!isSpent(supervisor, open)) return open;
    endSession(database, open.id, "context");
    print(
      supervisor,
      `fresh session: session ${open.id} ends, turns: ${open.turns}, ${describeContext(open)}`,
    );
  }
  supervisor.contextCompacted = false;
  const id = openSession(database, dispatcherId, options.profile);
  const session = readSession(database, id);
  if (session === undefined)
    throw new Error(`the assistant store lost the dispatcher session ${id}`);
  return session;
}

function isSpent({ settings, contextCompacted, retry }: Supervisor, open: SessionRow): boolean {
  return (
    contextCompacted ||
    needsFreshSession(open, settings.maxContextTokens) ||
    // Each refused attempt leaves the message of the turn in the conversation that it resumes.
    (open.sessionId !== undefined && outlastsSession(retry, Date.now()))
  );
}

/** A session past its context limit, or past 30 turns when the harness gives no figure. */
export function needsFreshSession(session: SessionRow, maxContextTokens: number): boolean {
  const { contextTokens, turns } = session;
  return contextTokens === undefined
    ? turns >= MAX_UNMEASURED_TURNS
    : contextTokens > maxContextTokens;
}

function describeContext({ contextTokens }: Pick<SessionRow, "contextTokens">): string {
  return `contextTokens: ${contextTokens ?? "unknown"}`;
}

function nameTurn({ id, turns }: SessionRow): string {
  return `turn ${turns + 1} of session ${id}`;
}

function finishTurn(
  supervisor: Supervisor,
  session: SessionRow,
  delivered: EventRow[],
  end: ChildEnd,
): void {
  const { exitCode, session: record } = end;
  supervisor.turnRunning = false;
  const name = nameTurn(session);
  const file =
    record === undefined ? "" : `, session file: ${displayPath(supervisor.ctx.cwd, record.path)}`;
  if (exitCode !== 0 || record?.frontmatter.status !== "succeeded") {
    if (supervisor.end === undefined) failTurn(supervisor, name, file, end);
    else print(supervisor, `${name} interrupted; its events stay pending${file}`);
    return;
  }
  const { sessionId, contextTokens, contextCompacted } = record.frontmatter;
  supervisor.turnSucceeded = true;
  supervisor.failures = [];
  supervisor.retry = undefined;
  supervisor.contextCompacted = contextCompacted;
  const measured = { contextTokens: contextTokens ?? undefined };
  recordTurn(supervisor.database, session.id, {
    ...measured,
    sessionId: sessionId ?? undefined,
    eventIds: delivered.map(({ id }) => id),
  });
  const outcome = readOutcome(record.result);
  print(
    supervisor,
    `${name} ended, ${describeContext(measured)}, outcome: ${outcome ?? "none, the loop goes on"}${file}`,
  );
  const report = record.result === undefined ? undefined : readReport(record.result);
  if (outcome === "done") requestEnd(supervisor, { reason: "done", exitCode: 0, report });
  if (outcome === "failed") requestEnd(supervisor, { reason: "failed", exitCode: 1, report });
}

function failTurn(
  supervisor: Supervisor,
  name: string,
  file: string,
  { exitCode, stderr, session: record }: ChildEnd,
): void {
  const reason = record === undefined ? "launch refused" : describeFailure(record);
  print(supervisor, `${name} failed, exit code ${exitCode}, ${reason}${file}`);
  supervisor.ctx.stderr.write(stderr);
  const retry = record === undefined ? undefined : retryAfterFailure(supervisor, record);
  if (record === undefined || retry === undefined) {
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
    return;
  }
  supervisor.retry = retry;
  supervisor.contextCompacted = record.frontmatter.contextCompacted;
  print(supervisor, `retry ${describeRetry(retry)}`);
}

/** Counts the failure. Returns the retry that follows it, if any. */
function retryAfterFailure(
  { database, dispatcherId, failures, turnSucceeded }: Supervisor,
  { frontmatter }: ReconciledSession,
): AwaitedRetry | undefined {
  failures.push(toTurnFailure(frontmatter, Date.now()));
  const next = retryAfter(failures, turnSucceeded);
  if (next === undefined) return;
  const lastEvent = Math.max(...listPendingEvents(database, dispatcherId).map(({ id }) => id));
  return { ...next, lastEvent };
}

// Each child is a run of the engine: on `SIGTERM`, it stops its agent, seals its session and exits.
async function endSupervisor(supervisor: Supervisor): Promise<number> {
  const { ctx, startPath, database, dispatcherId, children, round } = supervisor;
  const { reason, exitCode, report }: SupervisorEnd = supervisor.end ?? {
    reason: "failed",
    exitCode: 1,
  };
  signalChildren(supervisor, "SIGTERM");
  await Promise.race([
    Promise.all([...children.values(), round]),
    sleep(CHILD_STOP_GRACE_MS, undefined, { ref: false }),
  ]);
  signalChildren(supervisor, "SIGKILL");
  await Promise.all(children.values());
  // Left by a spawn or by a handling that failed.
  for (const run of listRunsInPhase(database, dispatcherId, "running")) {
    const lost = { form: ctx.form, startPath, run, session: undefined, stopped: true };
    endRun(database, dispatcherId, run.id, describeRunEnd(lost));
  }
  const session = findOpenSession(database, dispatcherId);
  if (session !== undefined) endSession(database, session.id, reason);
  if (report !== undefined && !supervisor.hungUp) ctx.stdout.write(`\n${report.trimEnd()}\n\n`);
  print(supervisor, `dispatcher ended: ${reason}`);
  return exitCode;
}
