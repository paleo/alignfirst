import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createOutputBuffer, type OutputBuffer, preview } from "./output-buffer.js";
import type { ParsedOutput } from "./json-output.js";
import type { ChildControl, PiProcessOptions } from "./pi-process.js";
import {
  type LaunchOptions,
  launchManaged,
  type ManagedProcess,
  type ProcessExit,
} from "./process-tree.js";
import type { SubagentRun } from "./run.js";

const MAX_LIVE_CHILDREN = 4;

export interface JobRegistry {
  origin: Origin;
  active: () => boolean;
  start: (input: StartInput, launch: LaunchContext, signal?: AbortSignal) => Promise<JobMetadata>;
  child: (input: ChildInput, signal: AbortSignal | undefined, onWait: () => void) => ChildLaunch;
  list: () => JobMetadata[];
  held: () => Job[];
  get: (id: string) => Job;
  stop: (id: string) => Promise<JobMetadata>;
  clear: (id: string) => Promise<void>;
  continue: (id: string, turns: number) => JobMetadata;
  steer: (id: string, message: string) => JobMetadata;
  wait: (input: WaitInput, signal?: AbortSignal) => Promise<WaitResult>;
  // The numbers of the harness status record.
  counts: () => JobCounts;
  retire: () => Promise<void>;
}

export interface JobCounts {
  // Jobs that hold the run.
  running: number;
  // Jobs whose outcome the model has not received.
  ended: number;
}

export interface Origin {
  sessionId: string;
  runtimeId: string;
  generation: number;
}

export interface JobMetadata {
  id: string;
  kind: "shell" | "subagent";
  status: "running" | "paused" | "succeeded" | "failed" | "cancelled";
  cwd: string;
  label?: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  signal?: string;
  error?: string;
  command?: string;
  unref?: true;
  outputBytes?: number;
  retainedBytes?: number;
  truncated?: boolean;
  agent?: string;
  model?: string;
}

export type Job = ShellJob | SubagentJob;

export interface JobBase {
  id: string;
  cwd: string;
  label?: string;
  startedAt: string;
  finishedAt?: string;
  status: JobMetadata["status"];
  error?: string;
  process?: ManagedProcess;
  accepted: boolean;
  cancelled: boolean;
  notice: "none" | "pending" | "handled";
  waiters: number;
  cleanupFailed: boolean;
  cleanup?: Promise<void>;
}

export interface ShellJob extends JobBase {
  kind: "shell";
  command: string;
  unref: boolean;
  output: OutputBuffer;
  ioError?: string;
  exit?: ProcessExit;
}

export interface SubagentJob extends JobBase {
  kind: "subagent";
  agent: string;
  model?: string;
  // The last finished run: its text is the answer that the output action returns.
  result?: SubagentRun;
  // Set once the child has received its task.
  control?: ChildControl;
  controller: AbortController;
  deadline?: number;
  ended?: Promise<SubagentRun>;
}

export interface StartInput {
  command: string;
  cwd?: string;
  label?: string;
  unref?: boolean;
}

export interface ChildInput {
  cwd: string;
  task: string;
  agent: string;
  model?: string;
  background: boolean;
  run: (options: PiProcessOptions) => Promise<SubagentRun>;
}

export interface ChildLaunch {
  job: SubagentJob;
  // Resolves once the child process has started; never resolves when its launch fails.
  started: Promise<void>;
  // Resolves with the latest answer at the first pause.
  paused: Promise<ParsedOutput>;
  ended: Promise<SubagentRun>;
}

export interface WaitInput {
  ids?: string[];
  any?: boolean;
  timeoutSeconds?: number;
}

export interface WaitResult {
  jobs: JobMetadata[];
  running: JobMetadata[];
  timedOut: boolean;
}

export interface LaunchContext {
  cwd: string;
  shell: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface RegistryOptions {
  origin: Origin;
  completed: (job: Job) => void;
  changed: () => void;
  launch?: (options: LaunchOptions) => ManagedProcess;
  beforeAcknowledge?: () => Promise<void>;
}

// What the child functions share with the registry.
interface Children {
  jobs: Map<string, Job>;
  // Children owned for cleanup only, without a handle: foreground ones and failed launches.
  unlisted: Set<SubagentJob>;
  slots: Slots;
  active: () => boolean;
  completed: (job: Job) => void;
  changed: () => void;
}

interface Slots {
  held: number;
  waiting: (() => void)[];
}

export function createRegistry(options: RegistryOptions): JobRegistry {
  const jobs = new Map<string, Job>();
  const starts = new Set<Promise<JobMetadata>>();
  const wakes = new Set<() => void>();
  let active = true;
  const changed = () => {
    for (const wake of wakes) wake();
    if (active) options.changed();
  };
  const children: Children = {
    jobs,
    unlisted: new Set(),
    slots: { held: 0, waiting: [] },
    active: () => active,
    completed: options.completed,
    changed,
  };
  const check = () => {
    if (!active) throw new Error("Background owner retired; this handle is no longer valid.");
  };
  const get = (id: string) => {
    check();
    const job = jobs.get(id);
    if (!job?.accepted) throw new Error("Unknown, cleared, foreign, or retired background handle.");
    return job;
  };
  const finish = (job: ShellJob) => finishJob(job, () => active, options.completed, changed);
  const stopJob = (job: Job) => {
    if (job.kind === "subagent") return finishChild(children, job);
    job.cancelled = true;
    return finish(job);
  };
  const child = (id: string, statuses: JobMetadata["status"][]) => {
    const job = get(id);
    if (job.kind !== "subagent" || job.control === undefined || !statuses.includes(job.status))
      throw new Error(`This action applies to a subagent job that is ${statuses.join(" or ")}.`);
    return { job, control: job.control };
  };
  return {
    origin: options.origin,
    active: () => active,
    start(input, launch, signal) {
      check();
      const live = [...jobs.values()].filter(
        (job) => job.kind === "shell" && job.status === "running",
      );
      if (live.length >= 8) {
        throw new Error("Eight shell jobs are live. Stop a job before starting another.");
      }
      if (jobs.size >= 32) {
        throw new Error("32 job records retained. Clear a terminal job before starting another.");
      }
      const job: ShellJob = {
        kind: "shell",
        id: randomUUID(),
        command: input.command,
        unref: input.unref === true,
        cwd: resolve(launch.cwd, input.cwd ?? "."),
        label: input.label,
        startedAt: new Date().toISOString(),
        status: "running",
        output: createOutputBuffer(),
        accepted: false,
        cancelled: false,
        notice: "none",
        waiters: 0,
        cleanupFailed: false,
      };
      jobs.set(job.id, job);
      const pending = startJob(job, launch, signal, options, check, finish, jobs);
      starts.add(pending);
      void pending
        .finally(() => {
          starts.delete(pending);
          changed();
        })
        .catch(() => {});
      return pending;
    },
    child(input, signal, onWait) {
      check();
      return launchChild(children, input, signal, onWait);
    },
    list() {
      check();
      return [...jobs.values()].filter((job) => job.accepted).map(jobMetadata);
    },
    held() {
      check();
      return [...jobs.values()].filter(
        (job) => job.accepted && job.notice === "pending" && !job.cancelled && job.waiters === 0,
      );
    },
    get,
    async stop(id) {
      const job = get(id);
      if (!live(job)) return jobMetadata(job);
      await stopJob(job);
      check();
      return jobMetadata(job);
    },
    async clear(id) {
      const job = get(id);
      if (job.status === "paused") {
        await stopJob(job);
        check();
      }
      if (live(job)) throw new Error("Only terminal jobs can be cleared.");
      jobs.delete(id);
      changed();
    },
    continue(id, turns) {
      const { job, control } = child(id, ["paused"]);
      job.status = "running";
      job.notice = "none";
      control.grant(turns);
      changed();
      return jobMetadata(job);
    },
    steer(id, message) {
      const { job, control } = child(id, ["running", "paused"]);
      control.steer(message);
      return jobMetadata(job);
    },
    async wait(input, signal) {
      check();
      // Jobs whose outcome the caller has not received: running ones, including those being stopped,
      // unacknowledged launches, reserved so they send no notice meanwhile, and held notices. Unref
      // jobs are awaited only by handle.
      const awaited =
        input.ids === undefined
          ? [...jobs.values()].filter(
              (job) =>
                job.status !== "cancelled" &&
                job.notice !== "handled" &&
                !(job.kind === "shell" && job.unref),
            )
          : [...new Set(input.ids)].map((id) => get(id));
      for (const job of awaited) ++job.waiters;
      try {
        const reason = await untilWoken(
          wakes,
          () => !active || waitHolds(awaited, jobs, input.any === true),
          input.timeoutSeconds,
          signal,
        );
        if (reason === "abort")
          throw new Error("Background wait interrupted; the jobs keep running.");
        check();
        return waitResult(
          awaited.filter((job) => job.accepted),
          [...jobs.values()],
          reason === "timeout",
        );
      } finally {
        for (const job of awaited) --job.waiters;
        for (const job of awaited) {
          if (job.notice === "pending" && job.waiters === 0) options.completed(job);
        }
        changed();
      }
    },
    counts() {
      const holding = [...jobs.values()].filter(
        (job) => job.accepted && !(job.kind === "shell" && job.unref),
      );
      return {
        running: holding.filter((job) => job.status === "running" && !job.cleanupFailed).length,
        ended: holding.filter((job) => job.notice === "pending" && !job.cancelled).length,
      };
    },
    async retire() {
      active = false;
      changed();
      const owned = () => [...jobs.values(), ...children.unlisted];
      const results = await Promise.allSettled([...owned().map(stopJob), ...starts]);
      const failures = results.filter((result) => result.status === "rejected");
      const unresolved = owned().filter((job) => live(job) && job.process);
      if (unresolved.length > 0) {
        throw new AggregateError(
          failures,
          "Job cleanup failed; unresolved process ownership retained.",
        );
      }
      jobs.clear();
      children.unlisted.clear();
    },
  };
}

function live(job: Job): boolean {
  return job.status === "running" || job.status === "paused";
}

// A launch refused before acknowledgement leaves the registry and no longer holds the wait.
function waitHolds(awaited: Job[], jobs: Map<string, Job>, any: boolean): boolean {
  const reported = (job: Job) => job.accepted && resolved(job);
  const settled = (job: Job) => reported(job) || jobs.get(job.id) !== job;
  return awaited.every(settled) || (any && awaited.some(reported));
}

function resolved(job: Job): boolean {
  return job.status !== "running" || job.cleanupFailed;
}

function untilWoken(
  wakes: Set<() => void>,
  holds: () => boolean,
  timeoutSeconds: number | undefined,
  signal: AbortSignal | undefined,
): Promise<"held" | "timeout" | "abort"> {
  return new Promise((resolve) => {
    const end = (reason: "held" | "timeout" | "abort") => {
      wakes.delete(wake);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(reason);
    };
    const wake = () => {
      if (holds()) end("held");
    };
    const abort = () => end("abort");
    const timer =
      timeoutSeconds === undefined
        ? undefined
        : setTimeout(() => end("timeout"), timeoutSeconds * 1000);
    wakes.add(wake);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    else wake();
  });
}

function waitResult(awaited: Job[], all: Job[], timedOut: boolean): WaitResult {
  const reported = awaited.filter(resolved);
  for (const job of reported) if (job.status !== "running") job.notice = "handled";
  const running = all.filter(
    (job) => job.accepted && job.status === "running" && !reported.includes(job),
  );
  return { jobs: reported.map(jobMetadata), running: running.map(jobMetadata), timedOut };
}

async function startJob(
  job: ShellJob,
  launch: LaunchContext,
  signal: AbortSignal | undefined,
  options: RegistryOptions,
  check: () => void,
  finish: (job: ShellJob) => Promise<void>,
  jobs: Map<string, Job>,
): Promise<JobMetadata> {
  const abort = () => {
    job.cancelled = true;
    if (job.process) void finish(job).catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    if (!(await stat(job.cwd)).isDirectory())
      throw new Error("Background cwd must be a directory.");
    check();
    if (job.cancelled) throw new Error("Background launch cancelled before acknowledgement.");
    job.process = (options.launch ?? launchManaged)({
      command: launch.shell,
      args: [...launch.args, job.command],
      cwd: job.cwd,
      env: launch.env,
      stdout: (chunk) => job.output.append("stdout", chunk),
      stderr: (chunk) => job.output.append("stderr", chunk),
      inputError: (error) => {
        job.ioError = preview(error.message, 512);
        job.error = job.ioError;
      },
    });
    job.process.child.stdin.end();
    void job.process.exited
      .then((exit) => {
        job.exit = exit;
        return finish(job);
      })
      .catch(() => {});
    const error = await job.process.spawned;
    if (error) throw error;
    await options.beforeAcknowledge?.();
    check();
    if (job.cancelled || signal?.aborted)
      throw new Error("Background launch cancelled before acknowledgement.");
    job.accepted = true;
    signal?.removeEventListener("abort", abort);
    if (job.status !== "running" && !job.cancelled) options.completed(job);
    return jobMetadata(job);
  } catch (error) {
    abort();
    if (job.process) {
      try {
        await finish(job);
      } catch (cleanupError) {
        job.accepted = true;
        throw new Error(
          `Background launch cleanup incomplete; retained handle ${job.id}: ${preview(cleanupError instanceof Error ? cleanupError.message : String(cleanupError), 512)}`,
        );
      }
    }
    if (job.status !== "running" || !job.process) jobs.delete(job.id);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

async function finishJob(
  job: ShellJob,
  active: () => boolean,
  completed: (job: Job) => void,
  changed: () => void,
): Promise<void> {
  if (job.cleanup) return job.cleanup;
  if (job.status !== "running" || !job.process) return;
  const managed = job.process;
  job.cleanup = (async () => {
    try {
      await managed.stop();
      job.exit = await managed.exited;
      job.output.finish();
      job.finishedAt = new Date().toISOString();
      job.error = job.exit.error === undefined ? job.ioError : preview(job.exit.error.message, 512);
      job.status = job.cancelled
        ? "cancelled"
        : job.exit.code === 0 && job.error === undefined
          ? "succeeded"
          : "failed";
      if (active() && job.accepted && !job.cancelled) completed(job);
    } catch (error) {
      job.cleanupFailed = true;
      job.error = `Cleanup incomplete: ${preview(error instanceof Error ? error.message : String(error), 512)}`;
      throw error;
    } finally {
      job.cleanup = undefined;
      changed();
    }
  })();
  return job.cleanup;
}

function launchChild(
  children: Children,
  input: ChildInput,
  signal: AbortSignal | undefined,
  onWait: () => void,
): ChildLaunch {
  if (input.background) reserveBackground(children);
  const job: SubagentJob = {
    kind: "subagent",
    id: randomUUID(),
    cwd: input.cwd,
    label: input.task.trim().split("\n")[0],
    agent: input.agent,
    model: input.model,
    startedAt: new Date().toISOString(),
    status: "running",
    controller: new AbortController(),
    accepted: false,
    cancelled: false,
    notice: "none",
    waiters: 0,
    cleanupFailed: false,
  };
  if (input.background) children.jobs.set(job.id, job);
  else children.unlisted.add(job);
  // The caller's signal cancels a foreground child for the whole call, a background one until it
  // has started.
  const abort = () => cancelChild(job);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let started!: () => void;
  let paused!: (answer: ParsedOutput) => void;
  const hooks: ChildHooks = {
    started(control) {
      job.control = control;
      if (input.background) {
        job.accepted = true;
        signal?.removeEventListener("abort", abort);
        children.changed();
      }
      started();
    },
    paused(answer) {
      // A paused foreground child continues as a job with a handle; its call reports the pause.
      const adopted = !job.accepted;
      if (adopted) {
        children.unlisted.delete(job);
        children.jobs.set(job.id, job);
        job.accepted = true;
        signal?.removeEventListener("abort", abort);
      }
      pauseChild(children, job, !adopted);
      paused(answer);
    },
  };
  const launch: ChildLaunch = {
    job,
    started: new Promise((resolve) => {
      started = resolve;
    }),
    paused: new Promise((resolve) => {
      paused = resolve;
    }),
    ended: runChild(children, job, input, onWait, hooks).finally(() =>
      signal?.removeEventListener("abort", abort),
    ),
  };
  job.ended = launch.ended;
  return launch;
}

interface ChildHooks {
  started: (control: ChildControl) => void;
  paused: (answer: ParsedOutput) => void;
}

// A pause is an outcome like an end: it gets a notice, unless the waiting call reports it.
function pauseChild(children: Children, job: SubagentJob, notify: boolean): void {
  job.status = "paused";
  if (notify) children.completed(job);
  else job.notice = "handled";
  children.changed();
}

function reserveBackground(children: Children): void {
  if (children.slots.held >= MAX_LIVE_CHILDREN)
    throw new Error("Four subagent children are live. Stop or await one before starting another.");
  if (children.jobs.size >= 32)
    throw new Error("32 job records retained. Clear a terminal job before starting another.");
  ++children.slots.held;
}

function cancelChild(job: SubagentJob): void {
  job.cancelled = true;
  job.deadline ??= Date.now() + 5_000;
  job.controller.abort();
}

async function runChild(
  children: Children,
  job: SubagentJob,
  input: ChildInput,
  onWait: () => void,
  hooks: ChildHooks,
): Promise<SubagentRun> {
  const slotted =
    input.background || (await acquireSlot(children.slots, job.controller.signal, onWait));
  const run = await input.run({
    signal: job.controller.signal,
    active: children.active,
    deadline: () => job.deadline,
    ...hooks,
    own(process) {
      job.process = process;
    },
    release() {
      job.process = undefined;
    },
  });
  endChild(children, job, run, slotted);
  return run;
}

async function acquireSlot(
  slots: Slots,
  signal: AbortSignal,
  onWait: () => void,
): Promise<boolean> {
  if (signal.aborted) return false;
  if (slots.held < MAX_LIVE_CHILDREN) {
    ++slots.held;
    return true;
  }
  return new Promise((resolve) => {
    const grant = () => {
      signal.removeEventListener("abort", cancel);
      resolve(true);
    };
    const cancel = () => {
      slots.waiting.splice(slots.waiting.indexOf(grant), 1);
      resolve(false);
    };
    // Queued before the progress update, so a call submitted from it queues behind this one.
    slots.waiting.push(grant);
    signal.addEventListener("abort", cancel, { once: true });
    // Progress updates are best effort.
    try {
      onWait();
    } catch {}
  });
}

// A child whose process is still owned failed its cleanup: it stays running and keeps its slot. A
// launch that failed has no handle, so it stays owned for cleanup only.
function endChild(children: Children, job: SubagentJob, run: SubagentRun, slotted: boolean): void {
  job.result = run;
  job.error = run.data.error === undefined ? undefined : preview(run.data.error, 512);
  if (job.process) {
    job.cleanupFailed = true;
    if (!job.accepted && children.jobs.delete(job.id)) children.unlisted.add(job);
  } else {
    const status = run.data.status === "succeeded" ? "succeeded" : "failed";
    closeChild(children, job, job.cancelled ? "cancelled" : status, slotted);
    if (job.accepted && !job.cancelled) children.completed(job);
  }
  children.changed();
}

function closeChild(
  children: Children,
  job: SubagentJob,
  status: JobMetadata["status"],
  slotted: boolean,
): void {
  job.status = status;
  job.finishedAt = new Date().toISOString();
  if (slotted) releaseSlot(children.slots);
  children.unlisted.delete(job);
  if (!job.accepted) children.jobs.delete(job.id);
}

// A released slot passes directly to the first waiting call, so a later arrival cannot take it.
function releaseSlot(slots: Slots): void {
  const next = slots.waiting.shift();
  if (next === undefined) --slots.held;
  else next();
}

// Cancels the run, then retries the stop of a process whose cleanup failed. A failure rejects and
// leaves the child owned for a later retry.
async function finishChild(children: Children, job: SubagentJob): Promise<void> {
  cancelChild(job);
  await job.ended;
  const managed = job.process;
  if (!managed) return;
  await managed.stop(job.deadline);
  if (job.process !== managed) return;
  job.process = undefined;
  closeChild(children, job, "cancelled", true);
  children.changed();
}

export function jobMetadata(job: Job): JobMetadata {
  const common: JobMetadata = {
    id: job.id,
    kind: job.kind,
    status: job.status,
    cwd: preview(job.cwd, 512),
    ...(job.label === undefined ? {} : { label: preview(job.label, 128) }),
    startedAt: job.startedAt,
    ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
    ...exitMetadata(job),
    ...(job.error === undefined ? {} : { error: job.error }),
  };
  if (job.kind === "subagent") {
    return {
      ...common,
      agent: preview(job.agent, 256),
      ...(job.model === undefined ? {} : { model: preview(job.model, 256) }),
    };
  }
  return {
    ...common,
    command: preview(job.command, 256),
    ...(job.unref ? { unref: true as const } : {}),
    ...job.output.metadata(),
  };
}

function exitMetadata(job: Job): Pick<JobMetadata, "exitCode" | "signal"> {
  const code = job.kind === "shell" ? job.exit?.code : job.result?.data.exitCode;
  const signal = job.kind === "shell" ? job.exit?.signal : job.result?.data.signal;
  return {
    ...(code == null ? {} : { exitCode: code }),
    ...(signal == null ? {} : { signal }),
  };
}
