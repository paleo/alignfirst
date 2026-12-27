import { constants } from "node:os";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { openActivity } from "../activity.js";
import { CliError } from "../cli-error.js";
import type { CommandContext, Output } from "../context.js";
import { errorMessage } from "../errors.js";
import { acquirePidLock, type PidLock } from "../pid-lock.js";
import {
  type Comparison,
  compareReading,
  type EventDraft,
  failureEvents,
  type Reading,
} from "./events.js";
import { judgeChange } from "./judge.js";
import { readSource } from "./sources/read-source.js";
import {
  listWatches,
  prepareOwnerLock,
  removeEndedWatch,
  updateWatch,
  type WatchEvent,
  type WatchRecord,
} from "./watch-store.js";

// The longest sleep between two reads of the records: a watch added or removed meanwhile counts
// from the next read.
const MAX_SLEEP_MS = 10_000;
// The longest delay of a timer: a later deadline re-arms it.
const MAX_TIMER_MS = 2 ** 31 - 1;
const TERMINATION_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export interface NextOptions {
  owner: string;
  timeoutMs?: number;
  json: boolean;
}

// Polls the owner's watches until a round yields events, prints them, and exits.
export async function runWatchNext(ctx: CommandContext, options: NextOptions): Promise<number> {
  const { owner } = options;
  if (listWatches(ctx.home, owner).length === 0) {
    throw new CliError(`Error: ${owner} has no watch. Add one with \`${ctx.form} watch add\`.`);
  }
  const lock = lockWatchOwner(ctx.home, owner);
  const activity = openActivity(ctx.home, {
    kind: "watch",
    owner,
    assistantId: null,
    agentId: null,
    cwd: ctx.cwd,
    ticket: null,
    sessionFile: null,
  });
  const release = () => {
    lock.release();
    activity.close();
  };
  const controller = new AbortController();
  const stopGuard = guardSignals(controller, release);
  try {
    await pollUntilEvents(ctx, options, controller.signal);
    return 0;
  } finally {
    stopGuard();
    release();
  }
}

/** The lock of the process that polls the watches of an owner. */
export function lockWatchOwner(home: string, owner: string): PidLock {
  const lock = acquirePidLock(prepareOwnerLock(home, owner));
  if (lock.kind === "acquired") return lock;
  throw new CliError(
    `Error: another \`watch next\` of ${owner} runs (pid ${lock.pid ?? "unknown"}).`,
  );
}

// A signal aborts the running polls, releases the lock and the activity record, and exits.
function guardSignals(controller: AbortController, release: () => void): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    controller.abort();
    release();
    process.exit(128 + constants.signals[signal]);
  };
  for (const signal of TERMINATION_SIGNALS) process.on(signal, onSignal);
  return () => {
    for (const signal of TERMINATION_SIGNALS) process.off(signal, onSignal);
  };
}

// The first round polls every watch; a later one, each watch whose interval has passed. Pending
// events left by an earlier call print with the first round.
async function pollUntilEvents(
  ctx: CommandContext,
  options: NextOptions,
  signal: AbortSignal,
): Promise<void> {
  const deadline = startDeadline(options.timeoutMs, signal);
  try {
    for (let round = 0; ; ++round) {
      const scope = { all: round === 0, signal: deadline.signal };
      if ((await pollWatches(ctx, options.owner, scope)) === 0) break;
      if (await printPending(ctx, options)) return;
      const wake = nextWake(listWatches(ctx.home, options.owner), deadline.at);
      if (wake === undefined) break;
      await sleep(Math.max(0, wake - Date.now()), undefined, { signal });
    }
    await writeOrFail(ctx, options.json ? "[]\n" : "No event.\n");
  } finally {
    deadline.clear();
  }
}

interface Deadline {
  at: number | undefined;
  // Aborted by the deadline as by a termination signal.
  signal: AbortSignal;
  clear(): void;
}

function startDeadline(timeoutMs: number | undefined, signal: AbortSignal): Deadline {
  if (timeoutMs === undefined) return { at: undefined, signal, clear: () => {} };
  const at = Date.now() + timeoutMs;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    const remaining = at - Date.now();
    if (remaining <= 0) controller.abort();
    else timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_MS));
  };
  arm();
  return {
    at,
    signal: AbortSignal.any([signal, controller.signal]),
    clear: () => clearTimeout(timer),
  };
}

export interface PollRound {
  /** Every watch, else each one whose interval has passed. */
  all: boolean;
  signal: AbortSignal;
}

/**
 * Polls the watches of an owner once, and leaves the new events in their records. Returns the number
 * of watches, with each ended one whose events are not delivered.
 */
export async function pollWatches(
  ctx: CommandContext,
  owner: string,
  { all, signal }: PollRound,
): Promise<number> {
  const records = listWatches(ctx.home, owner);
  const now = Date.now();
  const due = records.filter((record) => !record.ended && (all || dueTime(record) <= now));
  await Promise.all(due.map((record) => pollRecord(ctx, record, signal)));
  return records.length;
}

function dueTime(record: WatchRecord): number {
  return Date.parse(record.polledAt) + record.intervalMs;
}

// Writes the new snapshot with its events as pending, or the failure count, in one write, unless
// the watch was removed or replaced meanwhile. An aborted poll writes nothing.
async function pollRecord(
  ctx: CommandContext,
  record: WatchRecord,
  signal: AbortSignal,
): Promise<void> {
  const polledAt = new Date().toISOString();
  const outcome = await poll(ctx, record, signal);
  if (outcome === undefined) return;
  const { events, snapshot, ended, failures } = outcome;
  updateWatch(ctx.home, {
    ...record,
    snapshot,
    ended,
    failures,
    polledAt,
    pending: [...record.pending, ...events.map((event) => toEvent(record, event, polledAt))],
  });
}

interface PollOutcome extends Comparison {
  failures: number;
}

// A failed poll keeps the snapshot. An aborted one has no outcome.
async function poll(
  ctx: CommandContext,
  record: WatchRecord,
  signal: AbortSignal,
): Promise<PollOutcome | undefined> {
  try {
    const { env, home, form } = ctx;
    const context = { env, home, form, owner: record.owner, signal };
    const reading = await readSource(record.source, record.dir, context, record.snapshot);
    return { ...(await compare(ctx, record, reading, signal)), failures: 0 };
  } catch (error) {
    if (signal.aborted) return;
    const failures = record.failures + 1;
    const events = failureEvents(failures, errorMessage(error));
    return { events, snapshot: record.snapshot, failures };
  }
}

// The judge of a watch decides whether a changed output makes an event.
async function compare(
  ctx: CommandContext,
  record: WatchRecord,
  reading: Reading,
  signal: AbortSignal,
): Promise<Comparison> {
  const comparison = compareReading(record.snapshot, reading);
  const { judge, snapshot } = record;
  if (judge === null || snapshot.kind !== "output" || reading.kind !== "output") return comparison;
  if (snapshot.text === reading.text) return comparison;
  const request = {
    condition: judge,
    dir: record.dir,
    choice: record.judgeChoice,
    previous: snapshot.text,
    current: reading.text,
  };
  return { events: await judgeChange(ctx, request, signal), snapshot: comparison.snapshot };
}

function toEvent(record: WatchRecord, event: EventDraft, at: string): WatchEvent {
  return { watch: record.name, type: event.type, summary: event.summary, at };
}

// Returns whether it printed any event.
function printPending(ctx: CommandContext, { owner, json }: NextOptions): Promise<boolean> {
  return takePendingEvents(ctx.home, owner, (events, watches) =>
    writeOrFail(
      ctx,
      json
        ? `${JSON.stringify(events, undefined, 2)}\n`
        : `${events.map((event) => `${formatWatchEvent(event)}\n`).join("")}${formatReminder(ctx, watches)}`,
    ),
  );
}

/**
 * Passes the pending events of an owner to `accept`, with the number of its watches that go on. Once
 * it has returned, clears the events and removes the ended watches. Returns whether there was any
 * event. It reads the records again: a watch removed or replaced during its poll counts as the disk
 * holds it.
 */
export async function takePendingEvents(
  home: string,
  owner: string,
  accept: (events: WatchEvent[], watches: number) => void | Promise<void>,
): Promise<boolean> {
  const records = listWatches(home, owner);
  const events = records.flatMap((record) => record.pending);
  if (events.length === 0) return false;
  await accept(events, records.filter((record) => !record.ended).length);
  for (const record of records) {
    if (record.ended) removeEndedWatch(home, record);
    else if (record.pending.length > 0) updateWatch(home, { ...record, pending: [] });
  }
  return true;
}

export function formatWatchEvent({ watch, type, summary }: WatchEvent): string {
  return `[${watch}] ${type}: ${summary}`;
}

function formatReminder(ctx: CommandContext, watches: number): string {
  if (watches === 0) return "No watch remains.\n";
  const remaining = watches === 1 ? "1 watch remains" : `${watches} watches remain`;
  return `${remaining}. Polling resumes with the next \`${ctx.form} watch next\`.\n`;
}

// A closed reader fails the call, before the events are cleared.
async function writeOrFail(ctx: CommandContext, text: string): Promise<void> {
  try {
    await writeFlushed(ctx.stdout, text);
  } catch (error) {
    throw new CliError(
      `Error: cannot write to the output (${errorMessage(error)}); the events stay pending.`,
    );
  }
}

// Settles once a stream has flushed the text, or with its error. Any other output writes
// synchronously, so the wait cannot hang on an output that never reports.
function writeFlushed(output: Output, text: string): Promise<void> {
  if (!(output instanceof Writable)) {
    output.write(text);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    output.write(text, (error) => (error ? reject(error) : resolve()));
  });
}

// The next due time, bounded by the deadline and by the longest sleep. Undefined at the deadline.
function nextWake(records: WatchRecord[], deadline: number | undefined): number | undefined {
  const now = Date.now();
  if (deadline !== undefined && now >= deadline) return;
  return Math.min(
    now + MAX_SLEEP_MS,
    deadline ?? Number.POSITIVE_INFINITY,
    ...records.filter((record) => !record.ended).map(dueTime),
  );
}
