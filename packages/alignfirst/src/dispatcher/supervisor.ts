import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

import { openActivity } from "../activity.js";
import type { DispatcherSettings } from "../assistant/dispatcher-settings.js";
import { assistantIdentityKey, resolveCallerIdentity } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import { checkTurnLaunch } from "../code/code-cli.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { formatLocalTimestamp } from "../format.js";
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
  readProbe,
  spawnAssistantRun,
  spawnProbe,
  spawnTurn,
  type SupervisedChild,
  type TurnTarget,
} from "./children.js";
import { repairCrash } from "./crash-repair.js";
import {
  addEvent,
  type EndReason,
  endRun,
  endSession,
  endWait,
  ensureDispatcher,
  type EventRow,
  findLastSession,
  findOpenSession,
  findOpenWait,
  listAttempts,
  listLatestLoopRuns,
  listLoopSessions,
  listPendingEvents,
  listRunsInPhase,
  type NewWait,
  openSession,
  openWait,
  planAttempt,
  pruneDispatchers,
  readSession,
  recordAttempt,
  recordTurn,
  type RunRow,
  type SessionRow,
  setRunSessionFile,
  startRun,
  suspendWait,
  type WaitRow,
} from "./dispatcher-store.js";
import { appendToLog, findSessionLog, removeSessionLogs, sessionLogPath } from "./session-log.js";
import { dispatcherLockPath, requireStartPath, startPlaceSettings } from "./start-place.js";
import { describeEvent } from "./status.js";
import {
  composeTurnMessage,
  describeExit,
  describeFailure,
  describeRunEnd,
  NO_REQUEST,
  readOutcome,
  readReport,
} from "./turn-message.js";
import { describeHold, describeWait, isAttemptedAgain, isHeld, nextAttempt } from "./turn-wait.js";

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
  /** A turn or a probe runs. */
  attempting: boolean;
  /** A turn has succeeded since the start. */
  turnSucceeded: boolean;
  /** The harness compacted the context of the open session. */
  contextCompacted: boolean;
  /** The running poll round. */
  round?: Promise<void>;
  polled: boolean;
  /** The last failure of a poll round, printed once. */
  watchProblem?: string;
  /** The number of the last event printed. */
  lastEvent: number;
  /** The queued runs whose hold is printed. */
  heldRuns: Set<number>;
  /** The log of the last session. */
  logPath?: string;
  /** The last failure of a write to a log, printed once. */
  logProblem?: string;
  /** Set once, by the first cause of the end. */
  end?: SupervisorEnd;
  /** Aborted with `end`. */
  ending: AbortController;
  /** The terminal is gone: a write to it would fail. */
  hungUp: boolean;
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
        attempting: false,
        turnSucceeded: false,
        contextCompacted: false,
        polled: false,
        lastEvent: 0,
        heldRuns: new Set(),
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
  const { ctx, database, dispatcherId, owner } = supervisor;
  removeSessionLogs(ctx.home, pruneDispatchers(database));
  const last = findLastSession(database, dispatcherId);
  if (last !== undefined) supervisor.logPath = findSessionLog(ctx.home, last);
  const crashed = await repairCrash(supervisor);
  if (crashed !== undefined)
    print(supervisor, `the last supervisor ended without closing session ${crashed.id}`);
  // A supervisor that crashed left its attempt planned.
  suspendWait(database, dispatcherId, new Date(Date.now()));
  const newLoop = queueOpening(supervisor);
  const watchLock = lockWatchOwner(ctx.home, owner);
  const closeActivities = openActivities(supervisor);
  const stopGuard = guardSignals(supervisor);
  try {
    // Before the first turn, which may be long to come: each line goes to the log of a session.
    openNextSession(supervisor);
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

function print(supervisor: Supervisor, line: string): void {
  write(supervisor, `${formatLocalTimestamp(new Date(Date.now()), "second")} ${line}\n`);
}

/** Writes to the output and to the log of the session. A log that cannot be written stops nothing. */
function write(supervisor: Supervisor, text: string): void {
  const { ctx, hungUp, logPath, logProblem } = supervisor;
  if (!hungUp) ctx.stdout.write(text);
  if (logPath === undefined) return;
  try {
    appendToLog(logPath, text);
  } catch (error) {
    const problem = errorMessage(error);
    if (problem !== logProblem && !hungUp)
      ctx.stdout.write(`The log cannot be written: ${problem}\n`);
    supervisor.logProblem = problem;
  }
}

async function runCycle(supervisor: Supervisor): Promise<void> {
  const { signal } = supervisor.ending;
  while (!signal.aborted) {
    attempt(supervisor, () => {
      startQueuedRuns(supervisor);
      startPollRound(supervisor);
      attemptOnEvents(supervisor);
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
    withoutHeldRuns(supervisor, listRunsInPhase(database, dispatcherId, "queued")),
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

/** Leaves out the runs that a usage limit would refuse, and prints each hold once. */
function withoutHeldRuns(supervisor: Supervisor, queued: RunRow[]): RunRow[] {
  const { database, dispatcherId, heldRuns } = supervisor;
  const wait = findOpenWait(database, dispatcherId);
  if (wait === undefined) return queued;
  const attempts = listAttempts(database, wait.id);
  const held = queued.filter((run) => isHeld(run, wait, attempts));
  for (const { id, ticket } of held) {
    if (!heldRuns.has(id))
      print(supervisor, `run ${id} on ticket ${ticket} ${describeHold(wait.profile)}`);
  }
  supervisor.heldRuns = new Set(held.map(({ id }) => id));
  return queued.filter(({ id }) => !supervisor.heldRuns.has(id));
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

function finishRun(supervisor: Supervisor, run: RunRow, childEnd: ChildEnd): void {
  const { session, stderr, exitCode } = childEnd;
  const { ctx, startPath, database, dispatcherId } = supervisor;
  const stopped = supervisor.end !== undefined;
  const end = describeRunEnd({ form: ctx.form, startPath, run, session, stderr, stopped });
  endRun(database, dispatcherId, run.id, end);
  print(supervisor, `run ${run.id} ended, exit code ${exitCode}, ${describeRecord(childEnd)}`);
  // The cycle no longer prints the events.
  if (stopped) printNewEvents(supervisor, listPendingEvents(database, dispatcherId));
}

/**
 * The session file of a child, which holds the error of a failed run: it may hold a credential, and
 * is quoted nowhere. A refused launch leaves no file, and its diagnostic comes from the CLI.
 */
function describeRecord({ session, stderr }: ChildEnd): string {
  if (session !== undefined) return `session file: ${session.path}`;
  const diagnostic = stderr.trim();
  return diagnostic === "" ? "no session file" : `no session file: ${diagnostic}`;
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

function attemptOnEvents(supervisor: Supervisor): void {
  const { database, dispatcherId } = supervisor;
  const pending = listPendingEvents(database, dispatcherId);
  printNewEvents(supervisor, pending);
  if (supervisor.attempting || pending.length === 0) return;
  const wait = findOpenWait(database, dispatcherId);
  if (wait !== undefined && !isDue(wait)) return;
  if (wait?.cause === "usage_limit") startProbe(supervisor, wait);
  else startTurn(supervisor, pending, wait);
}

// The wait that a supervisor finds at its start has no planned attempt: it attempts at once.
function isDue({ nextAttemptAt }: WaitRow): boolean {
  return nextAttemptAt === undefined || Date.now() >= nextAttemptAt.getTime();
}

// A refused turn leaves its message in the conversation that it resumes. While a usage limit
// holds, a probe therefore goes first, and the session stays untouched.
function startProbe(supervisor: Supervisor, wait: WaitRow): void {
  const { ctx, startPath } = supervisor;
  const session = sessionOfNextTurn(supervisor);
  const child = spawnProbe(ctx, startPath, targetOf(supervisor, session));
  supervisor.attempting = true;
  follow(supervisor, child, (end) => finishProbe(supervisor, wait, end));
  print(supervisor, "probe of the usage limit started");
}

function targetOf({ options }: Supervisor, session: SessionRow): TurnTarget {
  return { sessionRowId: session.id, options: session.sessionId === undefined ? options : {} };
}

function finishProbe(supervisor: Supervisor, wait: WaitRow, end: ChildEnd): void {
  const { ctx, database, dispatcherId } = supervisor;
  supervisor.attempting = false;
  if (supervisor.end !== undefined) return;
  const probe = readProbe(end);
  const now = Date.now();
  if (probe?.exitReason === "completed") {
    recordAttempt(database, wait.id, {
      kind: "probe",
      result: "passed",
      attemptedAt: new Date(now),
    });
    print(supervisor, "probe passed: the usage limit is lifted");
    startTurn(supervisor, listPendingEvents(database, dispatcherId), wait);
    return;
  }
  const result = probe?.exitReason === "usage_limit" ? "refused" : "failed";
  const reason =
    probe === undefined
      ? `no result, exit code ${end.exitCode}`
      : describeExit(probe.exitReason, probe.limit);
  print(supervisor, `probe ${result}, ${reason}`);
  ctx.stderr.write(end.stderr);
  recordAttempt(database, wait.id, { kind: "probe", result, reason, attemptedAt: new Date(now) });
  planNextAttempt(supervisor, wait, parseReset(probe?.limitResetsAt), now);
}

function parseReset(limitResetsAt: string | null | undefined): Date | undefined {
  const resetsAt = Date.parse(limitResetsAt ?? "");
  return Number.isNaN(resetsAt) ? undefined : new Date(resetsAt);
}

/** Plans the next attempt of a wait. After the last one, the supervisor gives up. */
function planNextAttempt(
  supervisor: Supervisor,
  wait: WaitRow,
  /** The reset that the attempt announced. */
  announced: Date | undefined,
  now: number,
): void {
  const { database } = supervisor;
  const resetsAt = announced ?? wait.resetsAt;
  const attempts = listAttempts(database, wait.id).length;
  const nextAttemptAt = nextAttempt({ ...wait, resetsAt }, attempts, now);
  if (nextAttemptAt === undefined) {
    print(supervisor, "no attempt left: the dispatcher gives up");
    endWait(database, wait.id, "gave_up", new Date(now));
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
    return;
  }
  planAttempt(database, wait.id, nextAttemptAt, resetsAt);
  print(supervisor, describeWait({ ...wait, resetsAt, nextAttemptAt }, attempts));
}

function startTurn(supervisor: Supervisor, pending: EventRow[], wait: WaitRow | undefined): void {
  const { ctx, startPath } = supervisor;
  const session = sessionOfNextTurn(supervisor);
  const child = spawnTurn(ctx, startPath, {
    ...targetOf(supervisor, session),
    message: composeTurnMessage({
      form: ctx.form,
      continued: session.turns === 0 && loopHasBegun(supervisor),
      retried: wait !== undefined,
      limitLifted: wait?.cause === "usage_limit",
      pending,
    }),
  });
  supervisor.attempting = true;
  follow(supervisor, child, (end) => finishTurn(supervisor, session, pending, end));
  print(supervisor, `${nameTurn(session)} started, events: ${pending.length}`);
}

// A session whose only turn failed began nothing, unless that turn queued a run.
function loopHasBegun({ database, dispatcherId }: Supervisor): boolean {
  return (
    listLoopSessions(database, dispatcherId).some(({ turns }) => turns > 0) ||
    listLatestLoopRuns(database, dispatcherId).length > 0
  );
}

function sessionOfNextTurn(supervisor: Supervisor): SessionRow {
  const { database, dispatcherId } = supervisor;
  const open = findOpenSession(database, dispatcherId);
  if (open !== undefined) {
    if (!isSpent(supervisor, open)) return open;
    endSession(database, open.id, "context");
  }
  return openNextSession(supervisor);
}

function isSpent({ settings, contextCompacted }: Supervisor, open: SessionRow): boolean {
  return contextCompacted || needsFreshSession(open, settings.maxContextTokens);
}

/** A session past its context limit, or past 30 turns when the harness gives no figure. */
export function needsFreshSession(session: SessionRow, maxContextTokens: number): boolean {
  const { contextTokens, turns } = session;
  return contextTokens === undefined
    ? turns >= MAX_UNMEASURED_TURNS
    : contextTokens > maxContextTokens;
}

/** Opens a session, once the previous one has ended. The logs of the two name each other. */
function openNextSession(supervisor: Supervisor): SessionRow {
  const { ctx, options, database, dispatcherId, logPath: previousLog } = supervisor;
  const previous = findLastSession(database, dispatcherId);
  const id = openSession(database, dispatcherId, options.profile);
  const session = readSession(database, id);
  if (session === undefined)
    throw new Error(`the assistant store lost the dispatcher session ${id}`);
  const log = sessionLogPath(ctx.home, session);
  if (previous !== undefined)
    print(supervisor, `${describeSessionEnd(previous)}, next log: ${log}`);
  supervisor.logPath = log;
  const origin = previousLog === undefined ? "" : `, previous log: ${previousLog}`;
  print(supervisor, `session ${id} opened, log: ${log}${origin}`);
  supervisor.contextCompacted = false;
  return session;
}

function describeSessionEnd(session: SessionRow): string {
  const { id, endReason, turns } = session;
  return `session ${id} ended: ${endReason}, turns: ${turns}, ${describeContext(session)}`;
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
  supervisor.attempting = false;
  const name = nameTurn(session);
  const file = describeRecord(end);
  if (exitCode !== 0 || record?.frontmatter.status !== "succeeded") {
    if (supervisor.end === undefined) failTurn(supervisor, name, file, end);
    else print(supervisor, `${name} interrupted; its events stay pending, ${file}`);
    return;
  }
  const { sessionId, contextTokens, contextCompacted } = record.frontmatter;
  supervisor.turnSucceeded = true;
  supervisor.contextCompacted = contextCompacted;
  endWaitOnSuccess(supervisor);
  const measured = { contextTokens: contextTokens ?? undefined };
  recordTurn(supervisor.database, session.id, {
    ...measured,
    sessionId: sessionId ?? undefined,
    eventIds: delivered.map(({ id }) => id),
  });
  const outcome = readOutcome(record.result);
  print(
    supervisor,
    `${name} ended, ${describeContext(measured)}, outcome: ${outcome ?? "none, the loop goes on"}, ${file}`,
  );
  const report = record.result === undefined ? undefined : readReport(record.result);
  if (outcome === "done") requestEnd(supervisor, { reason: "done", exitCode: 0, report });
  if (outcome === "failed") requestEnd(supervisor, { reason: "failed", exitCode: 1, report });
}

function endWaitOnSuccess({ database, dispatcherId }: Supervisor): void {
  const wait = findOpenWait(database, dispatcherId);
  if (wait === undefined) return;
  const now = new Date(Date.now());
  recordAttempt(database, wait.id, { kind: "turn", result: "passed", attemptedAt: now });
  endWait(database, wait.id, "passed", now);
}

function failTurn(
  supervisor: Supervisor,
  name: string,
  file: string,
  { exitCode, stderr, session: record }: ChildEnd,
): void {
  const { database, dispatcherId } = supervisor;
  const reason = record === undefined ? "launch refused" : describeFailure(record);
  print(supervisor, `${name} failed, exit code ${exitCode}, ${reason}, ${file}`);
  // Without a session file, the line above holds it.
  if (record !== undefined) supervisor.ctx.stderr.write(stderr);
  const now = Date.now();
  const exitReason = record?.frontmatter.exitReason ?? null;
  const limited = exitReason === "usage_limit";
  const open = findOpenWait(database, dispatcherId);
  if (open !== undefined) {
    const result = limited ? "refused" : "failed";
    recordAttempt(database, open.id, { kind: "turn", result, reason, attemptedAt: new Date(now) });
  }
  if (record === undefined || !isAttemptedAgain(exitReason, supervisor.turnSucceeded)) {
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
    return;
  }
  supervisor.contextCompacted = record.frontmatter.contextCompacted;
  const resetsAt = parseReset(record.frontmatter.limitResetsAt);
  const cause = limited || open?.cause === "usage_limit" ? "usage_limit" : "failed_turn";
  const profile = record.frontmatter.profile ?? undefined;
  const wait =
    open?.cause === cause ? open : replaceWait(supervisor, open, now, { cause, reason, profile });
  planNextAttempt(supervisor, wait, resetsAt, now);
}

/** Opens a wait. A usage limit that refuses a retry takes over the wait of the failed turn. */
function replaceWait(
  { database, dispatcherId }: Supervisor,
  open: WaitRow | undefined,
  now: number,
  wait: Omit<NewWait, "startedAt">,
): WaitRow {
  const startedAt = new Date(now);
  if (open !== undefined) endWait(database, open.id, "usage_limit", startedAt);
  return openWait(database, dispatcherId, { ...wait, startedAt });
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
  suspendWait(database, dispatcherId, new Date(Date.now()));
  if (report !== undefined) write(supervisor, `\n${report.trimEnd()}\n\n`);
  print(supervisor, `dispatcher ended with session ${session?.id ?? "none"}: ${reason}`);
  return exitCode;
}
