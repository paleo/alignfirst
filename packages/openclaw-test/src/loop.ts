import type { ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type CellResult, cellLeafName, readCellResult } from "./cell-result.js";
import type { SelectedModel } from "./models.js";
import { printSummary, printTotalCost } from "./summary.js";
import { spawnHostProcess } from "./host-process.js";
import { WEBCHAT_SURFACE } from "./webchat.js";
import { ConfigError } from "./config-error.js";

// A top-level `surfaces` export, in any form, and the one form the host can read without running it.
const SURFACES_EXPORT = /^export\s+(?:(?:const|let|var)\s+surfaces\b|\{[^}]*\bsurfaces\b)/m;
const SURFACES_LITERAL =
  /^export const surfaces(?:\s*:\s*readonly string\[\])?\s*=\s*\[([^\]]*)\](?:\s+as const)?\s*;?\s*$/m;
const STRING_LITERAL = /^(?:"([^"\\]*)"|'([^'\\]*)')$/;

/** Ids of the `channels` of `openclaw.json`, plus the reserved `webchat` surface. */
export function expandChannelSelection(raw: string, openclawConfigPath: string): string[] {
  if (!raw) throw new ConfigError("run: --channel expects a non-empty value");
  const cfg = JSON.parse(readFileSync(openclawConfigPath, "utf8")) as {
    channels?: Record<string, unknown>;
  };
  const configured = Object.keys(cfg.channels ?? {});
  if (configured.length === 0)
    throw new ConfigError(`no channels declared in ${openclawConfigPath}`);
  const allowed = [...configured, WEBCHAT_SURFACE];
  if (raw === "all") return [...allowed].sort();
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (ids.length === 0) {
    throw new ConfigError(`run: --channel expects a non-empty list, got ${JSON.stringify(raw)}`);
  }
  const unknown = ids.filter((c) => !allowed.includes(c));
  if (unknown.length > 0) {
    throw new ConfigError(
      `unknown channel(s): ${unknown.join(", ")} — allowed: ${allowed.join(", ")}`,
    );
  }
  return [...new Set(ids)];
}

export function discoverScenarios(scenariosDir: string): string[] {
  return readdirSync(scenariosDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.slice(0, -".ts".length))
    .sort();
}

/**
 * Reads each scenario's `export const surfaces = ["…"];` from its source text; no module runs on
 * the host. A scenario without the export maps to `undefined`.
 */
export function readScenarioSurfaces(
  scenariosDir: string,
  scenarios: string[],
): Map<string, readonly string[] | undefined> {
  const surfaces = new Map<string, readonly string[] | undefined>();
  for (const scenario of scenarios) {
    const path = join(scenariosDir, `${scenario}.ts`);
    surfaces.set(scenario, parseSurfacesExport(path, readFileSync(path, "utf8")));
  }
  return surfaces;
}

function parseSurfacesExport(path: string, source: string): string[] | undefined {
  if (!SURFACES_EXPORT.test(source)) return;
  const list = SURFACES_LITERAL.exec(source)?.[1];
  if (list === undefined) throw invalidSurfacesError(path);
  const surfaces: string[] = [];
  for (const item of list.split(",")) {
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    const literal = STRING_LITERAL.exec(trimmed);
    if (!literal) throw invalidSurfacesError(path);
    surfaces.push(literal[1] ?? literal[2]);
  }
  return surfaces;
}

function invalidSurfacesError(path: string): ConfigError {
  return new ConfigError(
    `${path}: declare surfaces as an array of string literals, for example: export const surfaces: readonly string[] = ["webchat"];`,
  );
}

/** The number of cells a selection expands to; throws when a scenario keeps none. */
export function countCells(selection: CellSelection): number {
  return expandCells(selection).length;
}

export interface CellSelection {
  scenarios: string[];
  channels: string[];
  models: SelectedModel[];
  iterations: number;
  /** Per scenario, its `surfaces` export; without one, every selected channel except `webchat`. */
  scenarioSurfaces: ReadonlyMap<string, readonly string[] | undefined>;
}

export interface MatrixOptions extends CellSelection {
  /**
   * Renders the chosen model's ref into a run-scoped config and returns its path
   * (memoized per model). Worker loops hand it to every spawn via per-spawn env.
   */
  renderConfigPath: (model: SelectedModel) => string;
  maxFailures: number;
  /** Stop dispatching at the first failing cell; in-flight cells drain. */
  stopOnFail: boolean;
  reuseStack: boolean;
  /** Pool size; a serial run is a pool of 1 (inherited stdio, no status lines). */
  parallel: number;
  workers: WorkerContext[];
  /** Refresh the worker's private workspace copy; called before every cell. */
  refreshWorkspace: (worker: WorkerContext) => void;
  artifactsDir: string;
  /** Host-side path to the results dir; the host reads `*.json` from here. */
  resultsDir: string;
  /** Container-side path passed to the runner via `--results-dir`. */
  runnerResultsDir: string;
  baseStamp: string;
  spawnRunner?: SpawnFn;
  spawnRecreate?: SpawnFn;
  readResult?: (path: string) => CellResult | undefined;
}

export interface WorkerContext {
  /** 1-based. */
  index: number;
  /** Compose base args + `["-p", "<base>-w<i>"]`. */
  composeArgs: string[];
  /** Host-side per-worker gateway logs dir, bind-mounted into the worker's gateway. */
  gatewayLogsDir: string;
  /** Host-side per-worker workspace copy, bind-mounted into the worker's gateway. */
  workspaceDir: string;
  /** True when the worker's bus+gateway were already running before this command. */
  wasRunningBefore: boolean;
}

export type SpawnFn = (args: SpawnRequest) => Promise<number>;

export interface SpawnRequest {
  command: string;
  argv: string[];
  /** Extra env merged over `process.env` for this spawn only. */
  env?: Record<string, string>;
  /** When set, stdout+stderr are appended to this file instead of inherited. */
  logFile?: string;
  onChild?: (child: ChildProcess) => void;
}

/**
 * Per-worker env for a compose spawn. Compose re-interpolates bind mounts on
 * every invocation, so recreate, `run runner` and `up` must all carry it.
 */
export function workerSpawnEnv(worker: WorkerContext, configPath: string): Record<string, string> {
  return {
    OPENCLAW_CONFIG_PATH: configPath,
    OPENCLAW_TEST_GATEWAY_LOGS_DIR: worker.gatewayLogsDir,
    OPENCLAW_WORKSPACE_DIR: worker.workspaceDir,
  };
}

export async function runMatrix(opts: MatrixOptions): Promise<number> {
  const state: SchedulerState = {
    pending: expandCells(opts),
    runningPerModel: new Map(),
    pairFailures: new Map(),
    bailedPairs: new Set(),
    stopped: false,
    signalled: false,
    liveChildren: new Set(),
    records: [],
    exitCode: 0,
  };
  const ctx: WorkerLoopContext = {
    opts,
    state,
    spawnRunner: opts.spawnRunner ?? spawnHostProcess,
    spawnRecreate: opts.spawnRecreate ?? spawnHostProcess,
    readResult: opts.readResult ?? readCellResult,
    iterationWidth: opts.iterations > 1 ? String(opts.iterations).length : 0,
  };

  const onSignal = (sig: NodeJS.Signals) => {
    state.stopped = true;
    state.signalled = true;
    state.exitCode = sig === "SIGINT" ? 130 : 143;
    for (const child of state.liveChildren) child.kill(sig);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const settled = await Promise.allSettled(
      opts.workers.map(async (worker) => {
        try {
          await workerLoop(ctx, worker);
        } catch (error) {
          state.stopped = true;
          throw error;
        }
      }),
    );
    const failed = settled.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  const results = [...state.records]
    .sort((a, b) => a.cell.index - b.cell.index)
    .map((r) => r.result);
  printSummary(results, opts.baseStamp);
  printTotalCost(results);

  if (state.exitCode !== 0) return state.exitCode;
  return results.some((r) => r.verdict === "fail") ? 1 : 0;
}

interface Cell {
  /** Expansion order, for deterministic summary sorting. */
  index: number;
  model: SelectedModel;
  scenario: string;
  channel: string;
  iteration: number;
  /** `${model.id}|${scenario}|${channel}` — the `--max-failures` bail unit. */
  pairKey: string;
}

interface SchedulerState {
  pending: Cell[];
  /** Cells currently running, per model id — drives the model-spread dispatch. */
  runningPerModel: Map<string, number>;
  pairFailures: Map<string, number>;
  bailedPairs: Set<string>;
  /** No further dispatch; in-flight cells drain (unless killed by a signal). */
  stopped: boolean;
  signalled: boolean;
  liveChildren: Set<ChildProcess>;
  records: { cell: Cell; result: CellResult }[];
  /** A nonzero recreate exit wins over the fail-derived exit code. */
  exitCode: number;
}

interface WorkerLoopContext {
  opts: MatrixOptions;
  state: SchedulerState;
  spawnRunner: SpawnFn;
  spawnRecreate: SpawnFn;
  readResult: (path: string) => CellResult | undefined;
  iterationWidth: number;
}

/**
 * Full expansion in `model × scenario × channel × iteration` nesting order, without the
 * channels a scenario does not support.
 */
function expandCells(selection: CellSelection): Cell[] {
  const channelsByScenario = selectScenarioChannels(selection);
  const cells: Cell[] = [];
  for (const model of selection.models) {
    for (const scenario of selection.scenarios) {
      for (const channel of channelsByScenario.get(scenario) ?? []) {
        for (let iter = 1; iter <= selection.iterations; ++iter) {
          cells.push({
            index: cells.length,
            model,
            scenario,
            channel,
            iteration: iter,
            pairKey: `${model.id}|${scenario}|${channel}`,
          });
        }
      }
    }
  }
  return cells;
}

function selectScenarioChannels(selection: CellSelection): Map<string, string[]> {
  const channelsByScenario = new Map<string, string[]>();
  for (const scenario of selection.scenarios) {
    const surfaces = selection.scenarioSurfaces.get(scenario);
    const channels = selection.channels.filter((channel) =>
      surfaces ? surfaces.includes(channel) : channel !== WEBCHAT_SURFACE,
    );
    if (channels.length === 0) {
      const supported = surfaces ? surfaces.join(", ") : `every channel except ${WEBCHAT_SURFACE}`;
      throw new ConfigError(
        `scenario ${scenario} supports ${supported}; selected channels: ${selection.channels.join(", ")}`,
      );
    }
    channelsByScenario.set(scenario, channels);
  }
  return channelsByScenario;
}

async function workerLoop(ctx: WorkerLoopContext, worker: WorkerContext): Promise<void> {
  const { opts, state } = ctx;
  // The model the worker's gateway booted on. Workers are created lazily: the
  // first cell's `up -d --force-recreate` also creates a stack that isn't running.
  let loadedModelId: string | undefined;
  for (;;) {
    const cell = takeNextCell(state, opts.reuseStack ? loadedModelId : undefined);
    if (!cell) return;
    changeRunningCount(state, cell.model.id, 1);
    try {
      const recreated = await runCell(ctx, worker, cell, loadedModelId);
      if (recreated) loadedModelId = cell.model.id;
    } finally {
      changeRunningCount(state, cell.model.id, -1);
    }
  }
}

/**
 * Skip bailed pairs. Under `--reuse-stack` (`loadedModelId` given), first look for
 * a pending cell matching the loaded model to avoid the recreate; otherwise pick
 * the pending cell whose model has the fewest running cells (spreads providers,
 * softens rate-limit bursts; tie → expansion order).
 */
function takeNextCell(state: SchedulerState, loadedModelId: string | undefined): Cell | undefined {
  if (state.stopped) return;
  state.pending = state.pending.filter((c) => !state.bailedPairs.has(c.pairKey));
  if (state.pending.length === 0) return;
  const affinity =
    loadedModelId !== undefined
      ? state.pending.find((c) => c.model.id === loadedModelId)
      : undefined;
  const cell = affinity ?? leastLoadedModelCell(state);
  state.pending.splice(state.pending.indexOf(cell), 1);
  return cell;
}

// Linear scan is fine: `pending` is small and shrinks per take.
function leastLoadedModelCell(state: SchedulerState): Cell {
  let best = state.pending[0];
  let bestCount = state.runningPerModel.get(best.model.id) ?? 0;
  for (const cell of state.pending) {
    const count = state.runningPerModel.get(cell.model.id) ?? 0;
    if (count < bestCount) {
      best = cell;
      bestCount = count;
    }
  }
  return best;
}

function changeRunningCount(state: SchedulerState, modelId: string, delta: number): void {
  state.runningPerModel.set(modelId, (state.runningPerModel.get(modelId) ?? 0) + delta);
}

/** Returns true when the worker's stack was (re)created for this cell. */
async function runCell(
  ctx: WorkerLoopContext,
  worker: WorkerContext,
  cell: Cell,
  loadedModelId: string | undefined,
): Promise<boolean> {
  const { opts, state } = ctx;
  const leaf = cellLeafName({
    scenarioId: cell.scenario,
    modelId: cell.model.id,
    channel: cell.channel,
    iterationIndex: cell.iteration,
    iterationWidth: ctx.iterationWidth,
  });
  const env = workerSpawnEnv(worker, opts.renderConfigPath(cell.model));
  const logFile = opts.parallel > 1 ? join(opts.resultsDir, `${leaf}.log`) : undefined;
  if (opts.parallel > 1) console.log(`[w${worker.index}] ${leaf} started`);

  // Refresh even on the reuse-stack no-recreate path: the live gateway reads the
  // workspace lazily, so this is intentional despite the reuse-stack state-leak caveat.
  opts.refreshWorkspace(worker);

  const needRecreate = !opts.reuseStack || loadedModelId !== cell.model.id;
  if (needRecreate) {
    const code = await spawnTracked(ctx.spawnRecreate, state, {
      command: "docker",
      argv: [...worker.composeArgs, "up", "-d", "--force-recreate", "--wait", "bus", "gateway"],
      env,
      logFile,
    });
    if (state.signalled) return false;
    if (code !== 0) {
      state.stopped = true;
      state.exitCode = code;
      if (opts.parallel > 1) {
        console.error(`[w${worker.index}] ${leaf} bus+gateway recreate failed (exit ${code})`);
      }
      return false;
    }
  }

  const resultsPath = join(opts.resultsDir, `${leaf}.json`);
  const childExit = await spawnTracked(ctx.spawnRunner, state, {
    command: "docker",
    argv: [
      ...worker.composeArgs,
      "run",
      "--rm",
      // A one-shot container gets no network alias without it, and the gateway-side mock-CLI
      // shim's POST to `http://runner:43124` fails to resolve the host.
      "--use-aliases",
      "runner",
      "--scenario",
      cell.scenario,
      "--channel",
      cell.channel,
      "--model-id",
      cell.model.id,
      "--model-ref",
      cell.model.ref,
      "--iteration-index",
      String(cell.iteration),
      "--iteration-width",
      String(ctx.iterationWidth),
      "--base-stamp",
      opts.baseStamp,
      "--results-dir",
      opts.runnerResultsDir,
    ],
    env,
    logFile,
  });

  const result =
    ctx.readResult(resultsPath) ??
    synthesizeFailedResult({
      scenario: cell.scenario,
      channel: cell.channel,
      model: cell.model.id,
      iter: cell.iteration,
      resultsPath,
      childExit,
    });
  state.records.push({ cell, result });

  if (opts.parallel > 1) console.log(formatCellDone(worker.index, leaf, result));
  if (result.verdict === "fail") {
    if (opts.stopOnFail) state.stopped = true;
    const failures = (state.pairFailures.get(cell.pairKey) ?? 0) + 1;
    state.pairFailures.set(cell.pairKey, failures);
    if (failures > opts.maxFailures) state.bailedPairs.add(cell.pairKey);
  }
  return needRecreate;
}

async function spawnTracked(
  fn: SpawnFn,
  state: SchedulerState,
  req: SpawnRequest,
): Promise<number> {
  return fn({
    ...req,
    onChild: (child) => {
      state.liveChildren.add(child);
      child.on("close", () => state.liveChildren.delete(child));
    },
  });
}

function formatCellDone(workerIndex: number, leaf: string, r: CellResult): string {
  const verdict = r.verdict === "pass" ? "PASS" : "FAIL";
  const cost =
    r.judgeUsd === undefined
      ? `$${r.agentCostUsd.toFixed(4)} plus judge`
      : `$${(r.agentCostUsd + r.judgeUsd).toFixed(4)}`;
  return `[w${workerIndex}] ${leaf} ${verdict} (${Math.round(r.durationMs / 1000)}s, ${cost})`;
}

function synthesizeFailedResult(params: {
  scenario: string;
  channel: string;
  model: string;
  iter: number;
  resultsPath: string;
  childExit: number;
}): CellResult {
  console.warn(
    `run: missing or invalid cell record at ${params.resultsPath} (runner exit ${params.childExit}) — counting as fail`,
  );
  return {
    schemaVersion: 3,
    scenarioId: params.scenario,
    channel: params.channel,
    model: params.model,
    iterationIndex: params.iter,
    verdict: "fail",
    durationMs: 0,
    conversationId: "",
    artifactDirName: "",
    agentCostUsd: 0,
    agentTurns: 0,
    judgeUsd: 0,
    judgeUsages: [],
  };
}
