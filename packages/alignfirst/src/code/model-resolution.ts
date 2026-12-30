import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import { nativeDirectory } from "../harness/harness.js";
import {
  CatalogDiagnosticError,
  type CatalogModel,
  type CatalogOutput,
  type ModelCatalog,
  type ModelCatalogRunner,
  type ModelDiscoveryContext,
  ModelSignInRequiredError,
  runCatalogCommand,
  toCatalogModel,
} from "../harness/model-catalog.js";
import { LATEST } from "../harness/model-families.js";
import {
  type CatalogAgentId,
  type CodingAgentId,
  codingAgent,
  isCatalogAgentId,
} from "../harness/registry.js";
import type { Memory } from "../store/memory.js";
import { isFresh, readModelList, type StoredModelList, writeModelList } from "./model-lists.js";

const VERSION_EXPRESSION = "(\\d{1,3})(?:[.-](\\d{1,3}))?";

// The trimmed first line of `<cli> --version`; empty when the command fails.
export type CliVersionReader = (
  agent: CatalogAgentId,
  context: ModelDiscoveryContext,
) => Promise<string>;

export type ExecutableModelResolver = (
  agent: CodingAgentId,
  selectedModel: string | undefined,
  context: ModelDiscoveryContext,
) => Promise<string | undefined>;

export interface ResolverOptions {
  memory?: Memory;
  readVersion?: CliVersionReader;
  // Gives the current day; the write time comes from SQLite.
  now?: () => Date;
}

// The model lists of the model memory, for `alignfirst code models`.
export interface ModelLists {
  unavailability(): Promise<string | undefined>;
  // The remembered list of the context's profile, whatever its directory. Runs no native command.
  read(agent: CatalogAgentId, context: ModelDiscoveryContext): Promise<StoredModelList | undefined>;
  // Runs the version and catalog commands, stores the list and returns it.
  refresh(agent: CatalogAgentId, context: ModelDiscoveryContext): Promise<StoredModelList>;
  // The model a pattern selects in a list; undefined without a single newest match.
  select(agent: CatalogAgentId, list: StoredModelList, pattern: string): string | undefined;
}

/** A runner replaces the `run` of its catalog. */
export type CatalogRunners = Partial<Record<CatalogAgentId, ModelCatalogRunner>>;

interface Catalogs {
  runners: CatalogRunners;
  cache: CatalogCache;
}

type CatalogCache = WeakMap<NodeJS.ProcessEnv, Map<CatalogAgentId, Promise<readonly string[]>>>;

// A `{latest}` selector resolves from the remembered model list while it is fresh. The catalog
// command runs for a missing or stale list, and once more when a fresh list cannot resolve the
// pattern. Without an available memory, it runs at each resolution.
export function createExecutableModelResolver(
  runners: CatalogRunners = {},
  options: ResolverOptions = {},
): ExecutableModelResolver {
  const catalogs: Catalogs = { runners, cache: new WeakMap() };
  return async (agent, selectedModel, context) => {
    if (selectedModel === undefined) return;
    if (!isCatalogAgentId(agent) || !selectedModel.includes(LATEST)) return selectedModel;
    const memory = await availableMemory(options.memory);
    if (memory !== undefined) {
      return resolveRemembered({ ...options, memory, catalogs }, agent, selectedModel, context);
    }
    const models = await loadCatalog(catalogs, agent, context).catch((error: unknown) => {
      throw toResolutionError(agent, selectedModel, error);
    });
    return resolveIn(agent, models, selectedModel);
  };
}

interface RememberedResolution extends ResolverOptions {
  memory: Memory;
  catalogs: Catalogs;
}

// No transaction stays open while a native command runs: read, run the command, then write.
async function resolveRemembered(
  { memory, catalogs, readVersion = readCliVersion, now = () => new Date() }: RememberedResolution,
  agent: CatalogAgentId,
  pattern: string,
  context: ModelDiscoveryContext,
): Promise<string> {
  const cliVersion = await readVersion(agent, context);
  const configDir = nativeDirectory(codingAgent(agent), context);
  const stored = await readModelList(memory, agent, context);
  // The model of the stored list of the same directory, fresh or not.
  const remembered =
    stored?.configDir === configDir ? selectIn(agent, stored.models, pattern) : undefined;
  const fresh = stored !== undefined && isFresh(stored, cliVersion, configDir, now());
  if (remembered !== undefined && fresh) return remembered;
  let models: readonly string[];
  try {
    models = await loadCatalog(catalogs, agent, context);
  } catch (error) {
    if (remembered !== undefined) return remembered;
    throw toResolutionError(agent, pattern, error);
  }
  await writeModelList(memory, agent, context, { cliVersion, configDir, models });
  return resolveIn(agent, models, pattern);
}

export function createModelLists(
  memory: Memory,
  runners: CatalogRunners = {},
  readVersion: CliVersionReader = readCliVersion,
): ModelLists {
  return {
    unavailability: () => memory.unavailability(),
    read: (agent, context) => readModelList(memory, agent, context),
    async refresh(agent, context) {
      const cliVersion = await readVersion(agent, context);
      const catalog = catalogOf(agent, runners);
      const models = readCatalog(catalog, agent, await catalog.run(context));
      const configDir = nativeDirectory(codingAgent(agent), context);
      const stored = await writeModelList(memory, agent, context, {
        cliVersion,
        configDir,
        models,
      });
      if (stored === undefined) throw new Error("The model list could not be stored.");
      return stored;
    },
    select: (agent, list, pattern) => selectIn(agent, list.models, pattern),
  };
}

async function availableMemory(memory: Memory | undefined): Promise<Memory | undefined> {
  if (memory === undefined || (await memory.unavailability()) !== undefined) return;
  return memory;
}

async function readCliVersion(
  agent: CatalogAgentId,
  context: ModelDiscoveryContext,
): Promise<string> {
  try {
    const output = await runCatalogCommand(
      { name: codingAgent(agent).executable, args: ["--version"] },
      context,
    );
    return output.exitCode === 0 ? output.stdout.split("\n")[0].trim() : "";
  } catch {
    return "";
  }
}

// The parsed catalog of each effective environment and harness, for the process.
function loadCatalog(
  { runners, cache }: Catalogs,
  agent: CatalogAgentId,
  context: ModelDiscoveryContext,
): Promise<readonly string[]> {
  let byAgent = cache.get(context.env);
  if (byAgent === undefined) {
    byAgent = new Map();
    cache.set(context.env, byAgent);
  }
  let models = byAgent.get(agent);
  if (models === undefined) {
    const catalog = catalogOf(agent, runners);
    models = catalog.run(context).then((output) => readCatalog(catalog, agent, output));
    byAgent.set(agent, models);
  }
  return models;
}

function catalogOf(agent: CatalogAgentId, runners: CatalogRunners): ModelCatalog {
  const { catalog } = HARNESS_ADAPTERS[agent];
  return { ...catalog, run: runners[agent] ?? catalog.run };
}

function readCatalog(
  catalog: ModelCatalog,
  agent: CatalogAgentId,
  output: CatalogOutput,
): readonly string[] {
  if (catalog.isSignInRequired(output)) {
    throw new ModelSignInRequiredError(`${codingAgent(agent).name} requires sign-in.`);
  }
  if (output.exitCode !== 0) throw new Error("The model catalog command failed.");
  return catalog.parse(output.stdout);
}

// Names the pattern, never the catalog's own failure.
function toResolutionError(agent: CatalogAgentId, pattern: string, error: unknown): Error {
  if (error instanceof ModelSignInRequiredError || error instanceof CatalogDiagnosticError) {
    return error;
  }
  return new Error(modelPatternError(agent, pattern));
}

function resolveIn(agent: CatalogAgentId, models: readonly string[], pattern: string): string {
  const model = selectIn(agent, models, pattern);
  if (model === undefined) throw new Error(modelPatternError(agent, pattern));
  return model;
}

function selectIn(
  agent: CatalogAgentId,
  models: readonly string[],
  pattern: string,
): string | undefined {
  return newestModel(catalogModels(agent, models), pattern);
}

function catalogModels(agent: CatalogAgentId, models: readonly string[]): readonly CatalogModel[] {
  return HARNESS_ADAPTERS[agent].catalog.toModels?.(models) ?? models.map(toCatalogModel);
}

// The selector whose text is the pattern with the newest version in place of `{latest}`;
// undefined without a match, or when several selectors share the newest version.
function newestModel(models: readonly CatalogModel[], pattern: string): string | undefined {
  const expression = toVersionExpression(pattern);
  const candidates = models.flatMap(({ text, selector }): VersionedSelector[] => {
    const match = expression.exec(text);
    return match ? [{ selector, major: Number(match[1]), minor: Number(match[2] ?? 0) }] : [];
  });
  if (candidates.length === 0) return;
  const newest = candidates.reduce((best, candidate) =>
    compareVersions(candidate, best) > 0 ? candidate : best,
  );
  const [selector, ...others] = new Set(
    candidates.filter((c) => compareVersions(c, newest) === 0).map((c) => c.selector),
  );
  return others.length > 0 ? undefined : selector;
}

interface VersionedSelector {
  selector: string;
  major: number;
  minor: number;
}

function compareVersions(a: VersionedSelector, b: VersionedSelector): number {
  return a.major === b.major ? a.minor - b.minor : a.major - b.major;
}

// A second `{latest}` stays literal text, which no catalog holds.
function toVersionExpression(pattern: string): RegExp {
  const at = pattern.indexOf(LATEST);
  const before = pattern.slice(0, at);
  const after = pattern.slice(at + LATEST.length);
  return new RegExp(`^${escapeRegExp(before)}${VERSION_EXPRESSION}${escapeRegExp(after)}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function modelPatternError(agent: CatalogAgentId, pattern: string): string {
  const { name, models } = codingAgent(agent);
  return (
    `Unable to resolve ${name} model pattern ${JSON.stringify(pattern)} from its model catalog. ` +
    models.patternRemedy
  );
}
