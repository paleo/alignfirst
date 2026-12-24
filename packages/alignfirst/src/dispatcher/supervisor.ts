import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

import { openActivity } from "../activity.js";
import type { DispatcherSettings } from "../assistant/dispatcher-settings.js";
import { assistantIdentityKey, resolveCallerIdentity } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import { checkTurnLaunch, type RunTarget } from "../code/code-cli.js";
import type { ReconciledSession } from "../code/session-file.js";
import type { CommandContext, Output } from "../context.js";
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
  type AttemptKind,
  type AttemptResult,
  type EndReason,
  endRun,
  endSession,
  endWait,
  ensureDispatcher,
  type EventRow,
  findLastSession,
  findLastTurnAttempt,
  findOpenSession,
  listLatestLoopRuns,
  listLoopSessions,
  listOpenWaits,
  listPendingEvents,
  listRunsInPhase,
  listWaitsSince,
  openSession,
  openWait,
  planAttempt,
  pruneDispatchers,
  readSession,
  recordAttempt,
  recordTurn,
  requeueRun,
  type RunRow,
  type SessionRow,
  setRunSessionFile,
  startAttempt,
  startRun,
  suspendWait,
  type WaitCause,
  type WaitWithAttempts,
} from "./dispatcher-store.js";
import { appendToLog, findSessionLog, removeSessionLogs, sessionLogPath } from "./session-log.js";
import { dispatcherLockPath, requireStartPath, startPlaceSettings } from "./start-place.js";
import { describeEvent } from "./status.js";
import {
  composeTurnMessage,
  describeAbandonedRun,
  describeExit,
  describeFailure,
  describeRunEnd,
  NO_REQUEST,
  readOutcome,
  readReport,
  type RunEndInput,
  takeUpRun,
} from "./turn-message.js";
import {
  describeHold,
  describeTarget,
  describeWait,
  DOUBT_PERIOD_MS,
  findWait,
  isBlocking,
  isDoubtful,
  isHeldBack,
  isLifted,
  isRetried,
  isSameTarget,
  nextAttempt,
  runTarget,
} from "./turn-wait.js";

const TICK_MS = 1000;
// The limit of a session whose harness gives no context size.
const MAX_UNMEASURED_TURNS = 30;
const TERMINATION_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];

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
  /** What the turns run on: the options of `dispatcher run` select it for every session. */
  turnTarget: RunTarget;
  /** Each running child, with the handling of its end. */
  children: Map<SupervisedChild, Promise<void>>;
  turnRunning: boolean;
  /** The waits whose probe runs. */
  probing: Set<number>;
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
  /** The terminal is closed. */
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
  const turnTarget = checkTurnLaunch(ctx, {
    ...options,
    startPath,
    message: options.message ?? NO_REQUEST,
  });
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
        turnTarget,
        children: new Map(),
        turnRunning: false,
        probing: new Set(),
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
  const crashed = await repairCrash(supervisor, (run, record) =>
    settleRun(supervisor, run, { session: record, stopped: true }),
  );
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
// repeated signal is ignored. A closed terminal ends nothing: only its output is lost.
function guardSignals(supervisor: Supervisor): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    if (supervisor.end === undefined) {
      print(supervisor, `${signal} received: stopping the turn and the assistants`);
      requestEnd(supervisor, { reason: "stopped", exitCode: 128 + constants.signals[signal] });
    } else if (signal === "SIGINT") signalChildren(supervisor, "SIGINT");
  };
  const onHangup = () => {
    if (supervisor.hungUp) return;
    supervisor.hungUp = true;
    print(supervisor, "SIGHUP received: the dispatcher goes on, without output to the terminal");
  };
  for (const signal of TERMINATION_SIGNALS) process.on(signal, onSignal);
  process.on("SIGHUP", onHangup);
  return () => {
    for (const signal of TERMINATION_SIGNALS) process.off(signal, onSignal);
    process.off("SIGHUP", onHangup);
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

// `Date.now` is the clock that the tests move.
function print(supervisor: Supervisor, line: string): void {
  write(supervisor, `${formatLocalTimestamp(new Date(Date.now()), "second")} ${line}\n`);
}

/** Writes to the output and to the log of the session. A log that cannot be written stops nothing. */
function write(supervisor: Supervisor, text: string): void {
  const { ctx, logPath, logProblem } = supervisor;
  show(supervisor, ctx.stdout, text);
  if (logPath === undefined) return;
  try {
    appendToLog(logPath, text);
  } catch (error) {
    const problem = errorMessage(error);
    if (problem !== logProblem)
      show(supervisor, ctx.stdout, `The log cannot be written: ${problem}\n`);
    supervisor.logProblem = problem;
  }
}

// A file, as under `nohup`, still receives the output once the terminal is closed.
function show({ hungUp }: Supervisor, output: Output, text: string): void {
  if (!hungUp || output.isTTY !== true) output.write(text);
}

async function runCycle(supervisor: Supervisor): Promise<void> {
  const { signal } = supervisor.ending;
  while (!signal.aborted) {
    endOnError(supervisor, () => {
      startQueuedRuns(supervisor);
      startPollRound(supervisor);
      startDueProbes(supervisor);
      startTurnOnEvents(supervisor);
    });
    // The end interrupts the pause.
    await sleep(TICK_MS, undefined, { signal }).catch(() => {});
  }
}

// An action outside the main flow has no caller to fail: its error ends the supervisor.
function endOnError(supervisor: Supervisor, action: () => void): void {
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
      endOnError(supervisor, () => setRunSessionFile(database, run.id, path));
    });
    follow(supervisor, child, (end) => finishRun(supervisor, run, end));
    print(supervisor, `run ${run.id} started on ticket ${run.ticket}`);
  }
}

/** Leaves out the runs that a usage limit would refuse, and prints each hold once. */
function withoutHeldRuns(supervisor: Supervisor, queued: RunRow[]): RunRow[] {
  const { database, dispatcherId, heldRuns } = supervisor;
  const waits = listOpenWaits(database, dispatcherId);
  const held = queued.filter((run) => isHeldBack(waits, runTarget(run)));
  for (const run of held) {
    if (heldRuns.has(run.id)) continue;
    print(supervisor, `run ${run.id} on ticket ${run.ticket} ${describeHold(runTarget(run))}`);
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
    endOnError(supervisor, () => onEnd(end));
  });
  supervisor.children.set(child, handled);
}

function finishRun(supervisor: Supervisor, run: RunRow, childEnd: ChildEnd): void {
  const { session, stderr, exitCode } = childEnd;
  const { database, dispatcherId } = supervisor;
  const stopped = supervisor.end !== undefined;
  print(supervisor, `run ${run.id} ended, exit code ${exitCode}, ${describeRecord(childEnd)}`);
  settleRun(supervisor, run, { session, stderr, stopped });
  // The cycle no longer prints the events.
  if (stopped) printNewEvents(supervisor, listPendingEvents(database, dispatcherId));
}

/** Ends a run with its event, or queues it again after a usage limit. */
function settleRun(
  supervisor: Supervisor,
  run: RunRow,
  { session, stderr, stopped }: Pick<RunEndInput, "session" | "stderr" | "stopped">,
): void {
  const { ctx, startPath, database, dispatcherId } = supervisor;
  if (session !== undefined && isWaitedOut(supervisor, session, runTarget(run))) {
    requeueRefusedRun(supervisor, run, session);
    return;
  }
  const end = describeRunEnd({ form: ctx.form, startPath, run, session, stderr, stopped });
  endRun(database, dispatcherId, run.id, end);
  if (session !== undefined && !stopped) confirmLift(supervisor, runTarget(run), "run");
}

/** Whether a usage limit ended the session, and the supervisor waits it out. */
function isWaitedOut(
  supervisor: Supervisor,
  { frontmatter }: ReconciledSession,
  target: RunTarget,
): boolean {
  if (frontmatter.exitReason !== "usage_limit") return false;
  const { database, dispatcherId } = supervisor;
  const since = new Date(Date.now() - DOUBT_PERIOD_MS);
  if (!isDoubtful(listWaitsSince(database, dispatcherId, since), target)) return true;
  print(
    supervisor,
    `usage limit of ${describeTarget(target)} doubted, since the last probes met none: ` +
      "the refusal counts as a plain failure",
  );
  return false;
}

/** The wait of its profile and model holds the run, so no event tells the dispatcher. */
function requeueRefusedRun(supervisor: Supervisor, run: RunRow, session: ReconciledSession): void {
  const { ctx, database } = supervisor;
  const reason = describeFailure(session);
  requeueRun(database, run.id, takeUpRun(ctx.form, run, session));
  print(supervisor, `run ${run.id} on ticket ${run.ticket} refused and queued again, ${reason}`);
  recordFailure(supervisor, "usage_limit", runTarget(run), {
    kind: "run",
    result: "refused",
    reason,
    resetsAt: parseReset(session.frontmatter.limitResetsAt),
  });
}

interface Failure {
  kind: AttemptKind;
  result: AttemptResult;
  reason: string;
  /** The reset that a refusal announced. */
  resetsAt?: Date;
}

/**
 * Records a failure in the wait that covers it, opened when none does, and plans what follows. A
 * refusal behind a probe that passed is a new limit, with a wait and a schedule of its own.
 */
function recordFailure(
  supervisor: Supervisor,
  cause: WaitCause,
  /** What a usage limit refused. */
  target: RunTarget | undefined,
  { kind, result, reason, resetsAt }: Failure,
): void {
  const { database, dispatcherId } = supervisor;
  const now = Date.now();
  const at = new Date(now);
  const waitId = inTransaction(database, () => {
    const open = findWait(listOpenWaits(database, dispatcherId), cause, target);
    const lifted = open !== undefined && isLifted(open);
    if (lifted) endWait(database, open.id, "passed", at);
    const id =
      open === undefined || lifted
        ? openWait(database, dispatcherId, { cause, reason, ...target, startedAt: at })
        : open.id;
    recordAttempt(database, id, { kind, result, reason, attemptedAt: at });
    return id;
  });
  planNextAttempt(supervisor, waitId, resetsAt, now);
}

/** Plans the next attempt of a wait, or gives the wait up after the last one. */
function planNextAttempt(
  supervisor: Supervisor,
  waitId: number,
  /** The reset that the last attempt announced. */
  announced: Date | undefined,
  now: number,
): void {
  const { database, dispatcherId } = supervisor;
  const wait = listOpenWaits(database, dispatcherId).find(({ id }) => id === waitId);
  if (wait === undefined) return;
  const resetsAt = announced ?? wait.resetsAt;
  const nextAttemptAt = nextAttempt({ ...wait, resetsAt }, wait.attempts, now);
  if (nextAttemptAt === undefined) {
    endWait(database, wait.id, "gave_up", new Date(now));
    giveUp(supervisor, wait);
    return;
  }
  planAttempt(database, wait.id, nextAttemptAt, resetsAt);
  print(supervisor, describeWait({ ...wait, resetsAt, nextAttemptAt }));
}

/** Without its own turns, the dispatcher ends. It outlives the runs of another profile or model. */
function giveUp(supervisor: Supervisor, wait: WaitWithAttempts): void {
  const { database, dispatcherId, turnTarget } = supervisor;
  if (wait.cause === "failed_turn" || isSameTarget(wait, turnTarget)) {
    print(supervisor, "no attempt left: the dispatcher gives up");
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
    return;
  }
  print(supervisor, `no probe left for ${describeTarget(wait)}: its held runs fail`);
  const reason = wait.attempts.at(-1)?.reason ?? wait.reason;
  for (const run of listRunsInPhase(database, dispatcherId, "queued")) {
    if (isSameTarget(runTarget(run), wait))
      endRun(database, dispatcherId, run.id, describeAbandonedRun(run, reason));
  }
}

function parseReset(limitResetsAt: string | null | undefined): Date | undefined {
  if (limitResetsAt == null) return;
  const resetsAt = Date.parse(limitResetsAt);
  return Number.isNaN(resetsAt) ? undefined : new Date(resetsAt);
}

/**
 * Ends the wait that a probe found lifted, once a turn or a run on its profile and model was not
 * refused.
 */
function confirmLift(supervisor: Supervisor, target: RunTarget, kind: AttemptKind): void {
  const { database, dispatcherId } = supervisor;
  const wait = findWait(listOpenWaits(database, dispatcherId), "usage_limit", target);
  if (wait !== undefined && isLifted(wait)) passWait(supervisor, wait, kind);
}

function passWait({ database }: Supervisor, wait: WaitWithAttempts, kind: AttemptKind): void {
  const now = new Date(Date.now());
  inTransaction(database, () => {
    recordAttempt(database, wait.id, { kind, result: "passed", attemptedAt: now });
    endWait(database, wait.id, "passed", now);
  });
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

// A refused turn leaves its message in the conversation that it resumes, and a refused run in its
// own. While a usage limit holds, a probe therefore goes first, and the sessions stay untouched.
function startDueProbes(supervisor: Supervisor): void {
  const { ctx, startPath, database, dispatcherId, probing } = supervisor;
  for (const wait of listOpenWaits(database, dispatcherId)) {
    if (!isBlocking(wait) || probing.has(wait.id) || !isDue(wait)) continue;
    startAttempt(database, wait.id);
    probing.add(wait.id);
    const child = spawnProbe(ctx, startPath, wait);
    follow(supervisor, child, (end) => finishProbe(supervisor, wait, end));
    print(supervisor, `probe of ${describeTarget(wait)} started`);
  }
}

// The wait that a supervisor finds at its start has no planned attempt: it attempts at once.
function isDue({ nextAttemptAt }: WaitWithAttempts): boolean {
  return nextAttemptAt === undefined || Date.now() >= nextAttemptAt.getTime();
}

function finishProbe(supervisor: Supervisor, wait: WaitWithAttempts, end: ChildEnd): void {
  const { database } = supervisor;
  supervisor.probing.delete(wait.id);
  if (supervisor.end !== undefined) return;
  const probe = readProbe(end);
  const now = Date.now();
  const target = describeTarget(wait);
  if (probe?.exitReason === "completed") {
    recordAttempt(database, wait.id, {
      kind: "probe",
      result: "passed",
      attemptedAt: new Date(now),
    });
    print(supervisor, `probe of ${target} passed: its usage limit is lifted`);
    return;
  }
  const result = probe?.exitReason === "usage_limit" ? "refused" : "failed";
  const reason =
    probe === undefined ? describeLostProbe(end) : describeExit(probe.exitReason, probe.limit);
  print(supervisor, `probe of ${target} ${result}, ${reason}`);
  if (probe !== undefined) show(supervisor, supervisor.ctx.stderr, end.stderr);
  recordAttempt(database, wait.id, { kind: "probe", result, reason, attemptedAt: new Date(now) });
  planNextAttempt(supervisor, wait.id, parseReset(probe?.limitResetsAt), now);
}

// A probe that the CLI refused to launch, such as one on a profile that the settings no longer
// hold. Its diagnostic is the text of the CLI, as the one of `describeRecord`.
function describeLostProbe({ exitCode, stderr }: ChildEnd): string {
  const diagnostic = stderr.trim();
  return `no result, exit code ${exitCode}${diagnostic === "" ? "" : `: ${diagnostic}`}`;
}

function startTurnOnEvents(supervisor: Supervisor): void {
  const { database, dispatcherId, turnTarget } = supervisor;
  const pending = listPendingEvents(database, dispatcherId);
  printNewEvents(supervisor, pending);
  if (supervisor.turnRunning || pending.length === 0) return;
  const waits = listOpenWaits(database, dispatcherId);
  if (isHeldBack(waits, turnTarget)) return;
  const retry = findWait(waits, "failed_turn");
  if (retry !== undefined) {
    if (!isDue(retry)) return;
    startAttempt(database, retry.id);
  }
  startTurn(supervisor, pending, findFailedAttempt(supervisor, pending[0]));
}

/** How the last attempt at the oldest pending event ended, when it did not succeed. */
function findFailedAttempt(
  { database, dispatcherId }: Supervisor,
  oldest: EventRow,
): AttemptResult | undefined {
  const last = findLastTurnAttempt(database, dispatcherId);
  if (last === undefined || last.result === "passed" || last.attemptedAt < oldest.createdAt) return;
  return last.result;
}

function startTurn(
  supervisor: Supervisor,
  pending: EventRow[],
  /** How the previous attempt at the turn ended, when it did not succeed. */
  previous: AttemptResult | undefined,
): void {
  const { ctx, startPath } = supervisor;
  const session = sessionOfNextTurn(supervisor);
  const child = spawnTurn(ctx, startPath, {
    ...targetOf(supervisor, session),
    message: composeTurnMessage({
      form: ctx.form,
      continued: session.turns === 0 && loopHasBegun(supervisor),
      previous,
      pending,
    }),
  });
  supervisor.turnRunning = true;
  follow(supervisor, child, (end) => finishTurn(supervisor, session, pending, end));
  print(supervisor, `${nameTurn(session)} started, events: ${pending.length}`);
}

function targetOf({ options }: Supervisor, session: SessionRow): TurnTarget {
  return { sessionRowId: session.id, options: session.sessionId === undefined ? options : {} };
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
  supervisor.turnRunning = false;
  const name = nameTurn(session);
  const file = describeRecord(end);
  if (exitCode !== 0 || record?.frontmatter.status !== "succeeded") {
    if (supervisor.end === undefined) failTurn(supervisor, name, file, end);
    else print(supervisor, `${name} interrupted; its events stay pending, ${file}`);
    return;
  }
  const { sessionId, contextTokens, contextCompacted } = record.frontmatter;
  supervisor.contextCompacted = contextCompacted;
  passTurnWaits(supervisor);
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

function passTurnWaits(supervisor: Supervisor): void {
  const { database, dispatcherId, turnTarget } = supervisor;
  const retry = findWait(listOpenWaits(database, dispatcherId), "failed_turn");
  if (retry !== undefined) passWait(supervisor, retry, "turn");
  confirmLift(supervisor, turnTarget, "turn");
}

function failTurn(
  supervisor: Supervisor,
  name: string,
  file: string,
  { exitCode, stderr, session: record }: ChildEnd,
): void {
  const { turnTarget } = supervisor;
  const reason = record === undefined ? "launch refused" : describeFailure(record);
  print(supervisor, `${name} failed, exit code ${exitCode}, ${reason}, ${file}`);
  // Without a session file, the line above holds it.
  if (record !== undefined) show(supervisor, supervisor.ctx.stderr, stderr);
  const exitReason = record?.frontmatter.exitReason ?? null;
  if (record === undefined || !isRetried(exitReason)) {
    requestEnd(supervisor, { reason: "failed", exitCode: 1 });
    return;
  }
  supervisor.contextCompacted = record.frontmatter.contextCompacted;
  if (isWaitedOut(supervisor, record, turnTarget)) {
    const resetsAt = parseReset(record.frontmatter.limitResetsAt);
    const refusal: Failure = { kind: "turn", result: "refused", reason, resetsAt };
    recordFailure(supervisor, "usage_limit", turnTarget, refusal);
    return;
  }
  confirmLift(supervisor, turnTarget, "turn");
  recordFailure(supervisor, "failed_turn", undefined, { kind: "turn", result: "failed", reason });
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
