import { setTimeout as sleep } from "node:timers/promises";

import { CliError } from "../cli-error.js";
import { readMachineId } from "../code/machine-id.js";
import { listSessionRecords, type SessionRecord } from "../code/session-file.js";
import type { CommandContext } from "../context.js";
import { isProcessGone, isSameProcess } from "../process-probe.js";
import { resolveProjectLayout } from "../project-layout.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { CHILD_STOP_GRACE_MS, readChildSession } from "./children.js";
import {
  endRun,
  endSession,
  findOpenSession,
  listRunsInPhase,
  type RunRow,
  type SessionRow,
} from "./dispatcher-store.js";
import { describeRunEnd } from "./turn-message.js";

const KILL_GRACE_MS = 2_000;
const PROBE_MS = 100;

export interface CrashedDispatcher {
  ctx: CommandContext;
  startPath: string;
  database: SqliteDatabase;
  dispatcherId: string;
  /** The caller identity key of the dispatcher. */
  owner: string;
}

/**
 * Closes what a supervisor that crashed left open: its session and its runs. Its children may have
 * outlived it, so they are stopped first. Each run ends with its event, as after a stop. Returns
 * the session that it closed.
 */
export async function repairCrash(crashed: CrashedDispatcher): Promise<SessionRow | undefined> {
  const { ctx, startPath, database, dispatcherId } = crashed;
  const session = findOpenSession(database, dispatcherId);
  const runs = listRunsInPhase(database, dispatcherId, "running");
  if (session === undefined && runs.length === 0) return;
  await stopSurvivors(listSurvivors(crashed, runs));
  for (const run of runs) {
    const record = readRunSession(ctx, run);
    const end = { form: ctx.form, startPath, run, session: record, stopped: true };
    endRun(database, dispatcherId, run.id, describeRunEnd(end));
  }
  if (session !== undefined) endSession(database, session.id, "stopped");
  return session;
}

function readRunSession({ home }: CommandContext, { sessionFile }: RunRow) {
  return sessionFile === undefined ? undefined : readChildSession(home, sessionFile);
}

// The store does not hold the session file of a turn, nor the one of a run that had not printed it
// yet: the session records of the start place do.
function listSurvivors(crashed: CrashedDispatcher, runs: RunRow[]): SessionRecord[] {
  const { ctx, startPath, dispatcherId, owner } = crashed;
  const machineId = readMachineId(ctx.home);
  const { path } = resolveProjectLayout(startPath, ctx.home).locations._sessions;
  const recorded = listSessionRecords(path, machineId)
    .filter(({ frontmatter }) => frontmatter.role === "assistant")
    .filter(
      ({ frontmatter }) => frontmatter.owner === owner || frontmatter.assistantId === dispatcherId,
    );
  const ofRuns = runs.flatMap((run) => readRunSession(ctx, run) ?? []);
  return [...recorded, ...ofRuns].filter(
    (record) =>
      record.frontmatter.status === "running" &&
      record.frontmatter.machineId === machineId &&
      isAlive(record),
  );
}

function isAlive({ frontmatter: { pid, pidStartTime } }: SessionRecord): boolean {
  return pid !== null && !isProcessGone(pid, pidStartTime);
}

async function stopSurvivors(survivors: SessionRecord[]): Promise<void> {
  for (const survivor of survivors.filter(isAlive)) assertIdentified(survivor);
  await signalAndWait(survivors, "SIGTERM", CHILD_STOP_GRACE_MS);
  await signalAndWait(survivors.filter(isAlive), "SIGKILL", KILL_GRACE_MS);
}

// Without a matching start time, the pid may belong to an unrelated process by now.
function assertIdentified({ path, frontmatter: { pid, pidStartTime } }: SessionRecord): void {
  if (pid !== null && isSameProcess(pid, pidStartTime)) return;
  throw new CliError(
    `Error: the process ${pid} may be a run that outlived the last supervisor. Nothing ` +
      `proves it, so it was left alone. If it is that run, end it. Otherwise, delete ${path}. ` +
      "Then run the command again.",
  );
}

async function signalAndWait(
  survivors: SessionRecord[],
  signal: NodeJS.Signals,
  graceMs: number,
): Promise<void> {
  for (const pid of new Set(survivors.flatMap(({ frontmatter }) => frontmatter.pid ?? []))) {
    try {
      process.kill(pid, signal);
    } catch {
      // It exited meanwhile.
    }
  }
  const deadline = Date.now() + graceMs;
  while (survivors.some(isAlive) && Date.now() < deadline) await sleep(PROBE_MS);
}
