import { configFamilyExists, resolveConfigFamily } from "@alignfirst/workspace/config";
import {
  inspectKnownWorkspaceState,
  type KnownWorkspaceState,
  withRegistryLock,
  resolveWorkspaceStorage,
  type WorkspaceStorage,
} from "@alignfirst/workspace";
import { randomUUID } from "node:crypto";
import { withCompanionRegistryLock, processAlive } from "./companion-registry-lock.js";
import { canonicalPath } from "@alignfirst/workspace/git";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { AlignfirstHome } from "./alignfirst-home.js";
import { normalizeAssistantInstructionsItem } from "./assistant-instructions-setting.js";
import { CliError } from "./cli-error.js";
import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import { findMainWorktree, gitOutput, optionalRepositoryId } from "./git.js";
import {
  literal,
  integerBetween,
  isPlainObject,
  nonEmptyString,
  object,
  optional,
  parseShape,
  record,
  shapeError,
} from "./json-shape.js";
import { warnUnknownSetting } from "./settings-warning.js";
import { PROJECT_CONFIG_FAMILY, readProjectConfig } from "./project-config.js";
import type { ResolvedProjectConfig } from "./project-config-types.js";

export const ITEM_NAMES = [
  "alignfirst",
  ".alignfirst-instructions",
  "assistantInstructionsFile",
  "workspaceRuntime",
  "docs",
  ".plans",
  "_sessions",
] as const;
// Below the AlignFirst home: the companions and their registry.
const COMPANIONS_DIR = "companions";
const REGISTRY_FILE = "registry.json";
const DEFAULT_INSTRUCTIONS_FILE = "ASSISTANTS.md";

const itemSetting = literal("companion", "project", "auto");
const registryProjectShape = object<RegistryProject>(
  {
    dir: optional(dirValue),
    defaultLocation: optional(itemSetting),
    removalClaim: optional(
      object<RemovalClaim>({
        pid: integerBetween(1, Number.MAX_SAFE_INTEGER),
        token: nonEmptyString,
      }),
    ),
    assistant: optional(
      object<AssistantProjectSettings>({ profile: profileValue }, warnUnknownRegistrySetting),
    ),
    items: optional(registryItemsValue),
  },
  warnUnknownRegistrySetting,
);
const registryItemsShape = object<RegistryItems>(
  {
    alignfirst: optional(itemSetting),
    ".alignfirst-instructions": optional(itemSetting),
    assistantInstructionsFile: optional(itemSetting),
    workspaceRuntime: optional(itemSetting),
    docs: optional(itemSetting),
    ".plans": optional(itemSetting),
    _sessions: optional(literal("companion", "auto")),
  },
  warnUnknownRegistrySetting,
);
const registryFileShape = object<RegistryFile>(
  { projects: record(registryProjectValue) },
  warnUnknownRegistrySetting,
);

export type ItemName = (typeof ITEM_NAMES)[number];

export interface ProjectLayout {
  assistant: AssistantProjectSettings | null;
  companion: CompanionLayout | null;
  /** The project root the locations resolve from: the worktree top level, or the cwd outside Git. */
  root: string;
  locations: ProjectLocations;
  selectionOrigins: Record<ItemName, SelectionOrigin>;
  projectConfig?: ResolvedProjectConfig;
  storage: WorkspaceStorage;
}

export type SelectionOrigin = "item" | "defaultLocation" | "builtin";
export type ProjectLocations = Record<ItemName, ItemLocation>;

export interface AssistantProjectSettings {
  profile: string;
}

export interface CompanionLayout {
  /** Absolute. */
  dir: string;
  exists: boolean;
  /** The registry key, as written. */
  key: string;
  /** Effective settings after item overrides and the registration default. */
  items: ItemSettings;
  defaultLocation: ItemSetting;
}

export type ItemSettings = Record<ItemName, ItemSetting | SessionsSetting>;
export type ItemSetting = "companion" | "project" | "auto";
export type SessionsSetting = "companion" | "auto";

export interface ItemLocation {
  /** Absolute. */
  path: string;
  in: "project" | "companion";
  exists: boolean;
}

type FileItemName = Exclude<
  ItemName,
  "alignfirst" | "_sessions" | "workspaceRuntime" | "assistantInstructionsFile"
>;

interface RegistryFile {
  projects: Record<string, RegistryProject>;
}

interface RegistryProject {
  /** Relative to the real companions directory, or `~/…`, or absolute. */
  dir?: string;
  items?: RegistryItems;
  defaultLocation?: ItemSetting;
  assistant?: AssistantProjectSettings;
  removalClaim?: RemovalClaim;
}

interface RemovalClaim {
  pid: number;
  token: string;
}

interface RegistryItems {
  alignfirst?: ItemSetting;
  ".alignfirst-instructions"?: ItemSetting;
  assistantInstructionsFile?: ItemSetting;
  workspaceRuntime?: ItemSetting;
  docs?: ItemSetting;
  ".plans"?: ItemSetting;
  _sessions?: SessionsSetting;
}

interface Registry extends RegistryFile {
  path: string;
  raw: RawRegistryFile;
}

interface RawRegistryFile {
  [key: string]: unknown;
  projects: Record<string, RawRegistryProject>;
}

interface RawRegistryProject {
  [key: string]: unknown;
}

interface RegistryEntry {
  key: string;
  project: RegistryProject;
}

interface CompanionEntry extends RegistryEntry {
  /** The resolved `dir`. */
  dir: string;
}

/**
 * The registry and the companions follow the AlignFirst home. The `~` of a registry key or `dir`
 * stands for the home.
 */
export type LayoutContext = Pick<CommandContext, "home" | "alignfirstHome">;

export function layoutOf(ctx: CommandContext): ProjectLayout {
  ctx.layout ??= layoutForSelection(configSelectionOf(ctx));
  return ctx.layout;
}

/** The layout when it resolves; the caller leaves an invalid one to the check that reports it. */
export function readableLayout(ctx: CommandContext): ProjectLayout | undefined {
  try {
    return layoutOf(ctx);
  } catch {
    return;
  }
}

/** The selected configuration file, located without reading it. */
export function configSelectionOf(ctx: CommandContext): ConfigSelection {
  ctx.configSelection ??= selectConfig(ctx.cwd, ctx);
  return ctx.configSelection;
}

/** Clears the cached layout after a change of the companion registry. */
export function forgetLayout(ctx: CommandContext): void {
  ctx.layout = undefined;
  ctx.configSelection = undefined;
}

export function resolveProjectLayout(cwd: string, ctx: LayoutContext): ProjectLayout {
  return layoutForSelection(selectConfig(cwd, ctx));
}

export interface ConfigSelection {
  /** The selected configuration file, or its creation destination. */
  alignfirst: ItemLocation;
  root: string;
  companion: CompanionLayout | null;
  assistant: AssistantProjectSettings | null;
  selectionOrigins: Record<ItemName, SelectionOrigin>;
  mainWorktree: string | undefined;
}

function selectConfig(cwd: string, ctx: LayoutContext): ConfigSelection {
  const registry = readRegistry(ctx.alignfirstHome);
  const mainWorktree = findMainWorktree(cwd);
  const roots = layoutRootsOf(ctx);
  const entry =
    registry && mainWorktree !== undefined
      ? findEntry(registry, mainWorktree, roots.realHome)
      : undefined;
  return selectionForEntry(cwd, { registry, entry, mainWorktree, roots });
}

/** The real directories that the paths of the registry start from. */
interface LayoutRoots {
  realHome: string;
  /** A symlink there moves the companions elsewhere. */
  companionsRoot: string;
}

function layoutRootsOf({ home, alignfirstHome }: LayoutContext): LayoutRoots {
  return {
    realHome: realOrResolved(home),
    companionsRoot: canonicalPath(join(alignfirstHome.path, COMPANIONS_DIR)),
  };
}

interface LayoutSource {
  registry: Registry | undefined;
  entry: RegistryEntry | undefined;
  mainWorktree: string | undefined;
  roots: LayoutRoots;
}

function selectionForEntry(
  cwd: string,
  { registry, entry, mainWorktree, roots }: LayoutSource,
): ConfigSelection {
  const companion = registry && entry ? resolveCompanion(registry, entry, roots) : null;
  const root = projectRoot(cwd);
  const alignfirst = locateConfigFamily(root, companion);
  return {
    alignfirst,
    root,
    companion,
    assistant: entry?.project.assistant ?? null,
    selectionOrigins: selectionOriginsFor(entry?.project),
    mainWorktree,
  };
}

function layoutForSelection({
  alignfirst,
  root,
  companion,
  assistant,
  selectionOrigins,
  mainWorktree,
}: ConfigSelection): ProjectLayout {
  const projectConfig = alignfirst.exists
    ? { ...readProjectConfig(alignfirst.path), source: alignfirst.in }
    : undefined;
  const storage = resolveWorkspaceStorage(
    {
      in: companion?.items.workspaceRuntime === "companion" ? "companion" : "project",
      mainWorktree: mainWorktree ?? root,
      companionDir: companion?.dir,
    },
    root,
  );
  return {
    assistant,
    companion,
    root,
    projectConfig,
    selectionOrigins,
    storage,
    locations: resolveLocations(
      root,
      companion,
      alignfirst,
      projectConfig?.config.assistantInstructionsFile,
      storage,
    ),
  };
}

function selectionOriginsFor(
  project: RegistryProject | undefined,
): Record<ItemName, SelectionOrigin> {
  // Object.fromEntries loses the closed ITEM_NAMES key union.
  return Object.fromEntries(
    ITEM_NAMES.map((name) => [
      name,
      project?.items?.[name] !== undefined
        ? "item"
        : project?.defaultLocation !== undefined
          ? "defaultLocation"
          : "builtin",
    ]),
  ) as Record<ItemName, SelectionOrigin>;
}

function resolveCompanion(
  registry: Registry,
  entry: RegistryEntry,
  roots: LayoutRoots,
): CompanionLayout | null {
  if (entry.project.dir === undefined) return null;
  const dir = companionDir(entry.project.dir, roots);
  const items = effectiveItems(entry.project);
  assertValidItems(registry, items, entry);
  return {
    dir,
    exists: pathExists(dir),
    key: entry.key,
    items,
    defaultLocation: entry.project.defaultLocation ?? "auto",
  };
}

function registryProjectValue(value: unknown, path: string, warningPath = path): RegistryProject {
  const project = registryProjectShape(renameLegacyRegistryKeys(value), path, warningPath);
  if (
    project.dir === undefined &&
    (project.items !== undefined || project.defaultLocation !== undefined)
  )
    throw shapeError(path, 'define "dir" when "items" or "defaultLocation" is set');
  if (project.dir === undefined && project.assistant === undefined)
    throw shapeError(path, 'define "dir" or "assistant"');
  return project;
}

// compat(aligndev): remove in v1
function renameLegacyRegistryKeys(value: unknown): unknown {
  return isPlainObject(value) ? renameLegacyEntryKeys(value) : value;
}

/** Renames the keys `aligndev` and `items._aligndev` of an entry, silently. A new key wins. */
// compat(aligndev): remove in v1
function renameLegacyEntryKeys(project: RawRegistryProject): RawRegistryProject {
  const renamed = renameKey(project, "aligndev", "assistant");
  if (!isPlainObject(renamed.items)) return renamed;
  return { ...renamed, items: renameKey(renamed.items, "_aligndev", "_sessions") };
}

// compat(aligndev): remove in v1
function renameKey(
  value: Record<string, unknown>,
  legacy: string,
  current: string,
): Record<string, unknown> {
  if (!Object.hasOwn(value, legacy)) return value;
  const { [legacy]: legacyValue, ...rest } = value;
  return Object.hasOwn(rest, current) ? rest : { ...rest, [current]: legacyValue };
}

function registryItemsValue(value: unknown, path: string, warningPath = path): RegistryItems {
  return registryItemsShape(
    normalizeAssistantInstructionsItem(value, `companion registry ${warningPath}`),
    path,
    warningPath,
  );
}

function profileValue(value: unknown, path: string): string {
  const profile = nonEmptyString(value, path);
  if (profile.trim().length === 0) throw shapeError(path, "be a nonblank profile name");
  return profile;
}

function readRegistry(alignfirstHome: AlignfirstHome): Registry | undefined {
  const path = registryPath(alignfirstHome);
  if (!pathExists(path)) return;
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch (error) {
    throw invalidRegistry(path, errorMessage(error));
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalidRegistry(path, "must contain valid JSON");
  }
  const file = parseShape(registryFileShape, value, (detail) => invalidRegistry(path, detail));
  const badKey = Object.keys(file.projects).find((key) => !isUserPath(key));
  if (badKey !== undefined)
    throw invalidRegistry(
      path,
      `projects key must be an absolute path or start with ~/: ${badKey}`,
    );
  // The schema validates these object boundaries; retain unknown fields only for mutations.
  const raw = value as RawRegistryFile;
  return { path, projects: file.projects, raw };
}

function warnUnknownRegistrySetting(path: string, key: string): void {
  let hint: string | undefined;
  if (path === "" && key === "paths") {
    hint =
      'The registry now uses "projects" entries with a "dir"; convert paths manually. ' +
      'See "Convert the Companion Registry" in `alignfirst setup guide upgrade`.';
  } else if (path === "" && key === "root") {
    hint =
      "Make the directory that holds the registry a symlink, or use a per-project dir instead.";
  }
  warnUnknownSetting("companion registry", path, key, hint);
}

/** Validates the registry file alone, without Git; throws on an invalid one. */
export function registryFileState(alignfirstHome: AlignfirstHome): "absent" | "valid" {
  return readRegistry(alignfirstHome) === undefined ? "absent" : "valid";
}

export function registryPath(alignfirstHome: AlignfirstHome): string {
  return join(alignfirstHome.path, COMPANIONS_DIR, REGISTRY_FILE);
}

function invalidRegistry(path: string, detail: string): CliError {
  return new CliError(`Invalid ${path}: ${detail}`);
}

function dirValue(value: unknown, path: string): string {
  const dir = nonEmptyString(value, path);
  if (dir.trim().length === 0 || dir.includes("\u0000"))
    throw shapeError(path, "be a valid nonblank path");
  if (dir.startsWith("~") && !dir.startsWith("~/"))
    throw shapeError(path, "be a relative path, an absolute path or start with ~/");
  return dir;
}

function isUserPath(value: string): boolean {
  return (
    !value.includes("\u0000") && (value === "~" || value.startsWith("~/") || isAbsolute(value))
  );
}

function normalizePath(value: string, realHome: string): string {
  if (value === "~") return realHome;
  return realOrResolved(value.startsWith("~/") ? join(realHome, value.slice(2)) : value);
}

function realOrResolved(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

function findEntry(
  registry: Registry,
  mainWorktree: string,
  realHome: string,
): RegistryEntry | undefined {
  const key = Object.keys(registry.projects).find(
    (candidate) => normalizePath(candidate, realHome) === mainWorktree,
  );
  if (key === undefined) return;
  const project = registry.projects[key];
  return { key, project };
}

/** A relative `dir` joins the real companions directory, so a symlink there moves it too. */
function companionDir(dir: string, { realHome, companionsRoot }: LayoutRoots): string {
  if (dir.startsWith("~/") || isAbsolute(dir)) return normalizePath(dir, realHome);
  return realOrResolved(join(companionsRoot, dir));
}

function effectiveItems({ items = {}, defaultLocation = "auto" }: RegistryProject): ItemSettings {
  return {
    alignfirst: items.alignfirst ?? defaultLocation,
    ".alignfirst-instructions": items[".alignfirst-instructions"] ?? defaultLocation,
    assistantInstructionsFile: items.assistantInstructionsFile ?? defaultLocation,
    workspaceRuntime: items.workspaceRuntime ?? defaultLocation,
    docs: items.docs ?? defaultLocation,
    ".plans": items[".plans"] ?? defaultLocation,
    _sessions: items._sessions ?? (defaultLocation === "companion" ? "companion" : "auto"),
  };
}

function assertValidItems(registry: Registry, items: ItemSettings, entry: RegistryEntry): void {
  if (items._sessions !== "companion" || items[".plans"] !== "auto") return;
  throw invalidRegistry(
    registry.path,
    `"_sessions": "companion" requires ".plans" set to "companion" or "project" (key: ${entry.key})`,
  );
}

function resolveLocations(
  cwd: string,
  companion: CompanionLayout | null,
  alignfirst: ItemLocation,
  instructions: string | undefined,
  storage: WorkspaceStorage,
): ProjectLocations {
  const locate = (name: FileItemName) => locateItem(cwd, companion, name);
  const plans = locate(".plans");
  return {
    alignfirst,
    ".alignfirst-instructions": locate(".alignfirst-instructions"),
    assistantInstructionsFile: locateInstructions(cwd, companion, instructions),
    workspaceRuntime: {
      path: storage.runtimeDir,
      in: storage.in,
      exists: pathExists(storage.runtimeDir),
    },
    docs: locate("docs"),
    ".plans": plans,
    _sessions:
      companion?.items._sessions === "companion" ? companionCopy(companion, ".plans") : plans,
  };
}

function locateItem(
  cwd: string,
  companion: CompanionLayout | null,
  name: FileItemName,
): ItemLocation {
  const project = projectCopy(cwd, name);
  if (companion === null || companion.items[name] === "project") return project;
  const copy = companionCopy(companion, name);
  if (companion.items[name] === "companion" || copy.exists || !project.exists) return copy;
  return project;
}

export function projectRoot(cwd: string): string {
  if (
    optionalRepositoryId(cwd) === undefined ||
    gitOutput(cwd, "rev-parse", "--is-bare-repository") === "true"
  )
    return cwd;
  return gitOutput(cwd, "rev-parse", "--show-toplevel");
}

function locateConfigFamily(cwd: string, companion: CompanionLayout | null): ItemLocation {
  try {
    const setting = companion?.items.alignfirst;
    const useCompanion =
      companion !== null &&
      setting !== "project" &&
      (setting === "companion" ||
        configFamilyExists(companion.dir, PROJECT_CONFIG_FAMILY) ||
        !configFamilyExists(cwd, PROJECT_CONFIG_FAMILY));
    const directory = useCompanion ? companion.dir : cwd;
    return {
      ...resolveConfigFamily(directory, PROJECT_CONFIG_FAMILY),
      in: useCompanion ? "companion" : "project",
    };
  } catch (error) {
    throw new CliError(errorMessage(error));
  }
}

function locateInstructions(
  root: string,
  companion: CompanionLayout | null,
  configuredName: string | undefined,
): ItemLocation {
  const name = configuredName ?? DEFAULT_INSTRUCTIONS_FILE;
  if (name.trim().length === 0 || name.includes("\u0000") || isAbsolute(name))
    throw new CliError("assistantInstructionsFile must be a nonblank relative file path.");
  const setting = companion?.items.assistantInstructionsFile;
  const useCompanion =
    companion !== null &&
    setting !== "project" &&
    (setting === "companion" ||
      pathExists(resolve(companion.dir, name)) ||
      !pathExists(resolve(root, name)));
  return instructionCopy(
    useCompanion ? companion.dir : root,
    name,
    useCompanion ? "companion" : "project",
  );
}

function instructionCopy(
  root: string,
  name: string,
  placement: "project" | "companion",
): ItemLocation {
  const path = resolve(root, name);
  if (!isSameOrInside(path, resolve(root)))
    throw new CliError("assistantInstructionsFile must remain within its selected root.");
  return { path, in: placement, exists: pathExists(path) };
}

/**
 * Refuses an assistant guide whose symbolic links lead out of its selected root. A missing guide
 * is checked through its deepest reachable folder, so a broken link leaves it missing.
 */
export function assertInstructionsInRoot(layout: ProjectLayout): void {
  const { path, in: placement, exists } = layout.locations.assistantInstructionsFile;
  const root = placement === "companion" && layout.companion ? layout.companion.dir : layout.root;
  const checked = exists ? path : deepestReachablePath(path);
  if (isSameOrInside(canonicalInstructionPath(checked), canonicalPath(root))) return;
  throw new CliError(
    `The assistant guide ${path} leads outside ${root} through a symbolic link. ` +
      `It must stay within ${root}.`,
  );
}

function deepestReachablePath(path: string): string {
  const parent = dirname(path);
  return parent === path || existsSync(path) ? path : deepestReachablePath(parent);
}

function canonicalInstructionPath(path: string, links = new Set<string>()): string {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) {
    if (links.has(path))
      throw new CliError(
        `The path of the assistant guide loops through the symbolic link ${path}.`,
      );
    links.add(path);
    return canonicalInstructionPath(resolve(dirname(path), readlinkSync(path)), links);
  }
  const parent = dirname(path);
  if (parent === path) return canonicalPath(path);
  return join(canonicalInstructionPath(parent, links), relative(parent, path));
}

function projectCopy(cwd: string, name: string): ItemLocation {
  const path = join(cwd, name);
  return { path, in: "project", exists: pathExists(path) };
}

function companionCopy(companion: CompanionLayout, name: string): ItemLocation {
  const path = join(companion.dir, name);
  return { path, in: "companion", exists: pathExists(path) };
}

/** An lstat check, so a broken `.plans` symlink still resolves in place. */
function pathExists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** One line: `<name>: <path> (<in>)`, with `, missing` when absent and the setting after the name. */
export function renderItemLocation(
  name: ItemName,
  location: ItemLocation,
  setting?: ItemSetting | SessionsSetting,
): string {
  const label = setting === undefined ? name : `${name} (${setting})`;
  return `${label}: ${location.path} (${location.in}${location.exists ? "" : ", missing"})`;
}

/** The `_sessions` tree when it is not the resolved `.plans` and exists. */
export function separateSessionTree(layout: ProjectLayout): string | undefined {
  const sessions = layout.locations._sessions;
  if (!sessions.exists || sessions.path === layout.locations[".plans"].path) return;
  return sessions.path;
}

export interface CompanionRegistration {
  registry: string;
  /** The original matched key, or the key added. */
  key: string;
  /** A companion was added, including to an existing profile-only entry. */
  added: boolean;
  /** The selections changed an existing companion registration. */
  updated: boolean;
  /** Absolute. */
  dir: string;
  exists: boolean;
  created: boolean;
}

export interface CompanionRegistrationOptions {
  /** The `dir` of a new entry, as written; defaults to the companion name. */
  dir?: string;
  createDir: boolean;
  /** Sets the registration's `defaultLocation`; validated by the registry shape. */
  defaultLocation?: string;
  /** Sets these items and keeps the others; values are validated by the registry shape. */
  items?: Partial<Record<ItemName, string>>;
}

/**
 * Registers the main worktree of `cwd` with every item on `"auto"`, unless it is registered, then
 * applies the selections. Creates the registry when it is missing, and the companion directory
 * with `createDir`. A change of workspace storage requires the current storage to hold no
 * workspace resources: its runtime lock stays held until the registry is written.
 */
export async function registerCompanion(
  cwd: string,
  ctx: LayoutContext,
  options: CompanionRegistrationOptions,
): Promise<CompanionRegistration> {
  const mainWorktree = requireMainWorktree(cwd);
  const path = registryPath(ctx.alignfirstHome);
  const first = await withCompanionRegistryLock(path, () =>
    registerCompanionLocked(mainWorktree, ctx, options),
  );
  if ("registration" in first) return first.registration;
  const current = first.storageMoveFrom;
  const second = await withWorkspaceState(current, (state) => {
    if (state.requiresCleanup)
      throw new CliError(
        "The current workspace storage still owns workspace resources or incomplete cleanup. Complete teardown/removal under the current selection before moving workspaceRuntime.",
      );
    return withCompanionRegistryLock(path, () =>
      registerCompanionLocked(mainWorktree, ctx, options, current),
    );
  });
  if ("registration" in second) return second.registration;
  throw new CliError("The companion selection changed concurrently. Retry.");
}

/** The layout that `registerCompanion` would produce with these options, without any change. */
export function previewCompanionRegistration(
  cwd: string,
  ctx: LayoutContext,
  options: CompanionRegistrationOptions,
): ProjectLayout {
  const mainWorktree = requireMainWorktree(cwd);
  const plan = planRegistration(mainWorktree, ctx, options);
  return layoutForSelection(
    selectionForEntry(cwd, {
      registry: plan.registry,
      entry: { key: plan.entry.key, project: plan.project },
      mainWorktree,
      roots: plan.roots,
    }),
  );
}

type LockedRegistration =
  { registration: CompanionRegistration } | { storageMoveFrom: WorkspaceStorage };

/**
 * Writes nothing and returns the current storage when the selections move the workspace storage
 * away from a storage other than `inspected`.
 */
function registerCompanionLocked(
  mainWorktree: string,
  ctx: LayoutContext,
  options: CompanionRegistrationOptions,
  inspected?: WorkspaceStorage,
): LockedRegistration {
  const { registry, existing, entry, project } = planRegistration(mainWorktree, ctx, options);
  const current = workspaceStorageOf(mainWorktree, existing);
  const selected = workspaceStorageOf(mainWorktree, { ...entry, project });
  if (
    current.registryDir !== selected.registryDir &&
    current.registryDir !== inspected?.registryDir
  )
    return { storageMoveFrom: current };
  const original = registry.raw.projects[entry.key];
  // compat(aligndev): remove in v1 (renameLegacyEntryKeys)
  const rawProject = withSelections(
    renameLegacyEntryKeys({ ...original, dir: entry.project.dir }),
    options,
  );
  const changed = JSON.stringify(rawProject) !== JSON.stringify(original);
  if (changed) writeRegistry(registry, { ...registry.raw.projects, [entry.key]: rawProject });
  const created = options.createDir && !pathExists(entry.dir);
  if (created) mkdirSync(entry.dir, { recursive: true });
  return {
    registration: {
      registry: registry.path,
      key: entry.key,
      added: existing === undefined,
      updated: existing !== undefined && changed,
      dir: entry.dir,
      exists: pathExists(entry.dir),
      created,
    },
  };
}

interface RegistrationPlan {
  roots: LayoutRoots;
  registry: Registry;
  /** The registration holding a companion, before the change. */
  existing: CompanionEntry | undefined;
  /** The registration to write, before the selections. */
  entry: CompanionEntry;
  /** The registration after the selections. */
  project: RegistryProject;
}

function planRegistration(
  mainWorktree: string,
  ctx: LayoutContext,
  options: CompanionRegistrationOptions,
): RegistrationPlan {
  const roots = layoutRootsOf(ctx);
  const registry = readRegistry(ctx.alignfirstHome) ?? {
    path: registryPath(ctx.alignfirstHome),
    projects: {},
    raw: { projects: {} },
  };
  const registered = findEntry(registry, mainWorktree, roots.realHome);
  assertNoCompanionRemoval(registered);
  const existing =
    registered?.project.dir === undefined
      ? undefined
      : { ...registered, dir: companionDir(registered.project.dir, roots) };
  if (existing && options.dir !== undefined) assertRegisteredDir(existing, options.dir, roots);
  const entry = existing ?? newEntry(registry, mainWorktree, roots, options.dir, registered);
  const project = selectedProject(registry, entry, options);
  return { roots, registry, existing, entry, project };
}

function selectedProject(
  registry: Registry,
  entry: CompanionEntry,
  { defaultLocation, items }: CompanionRegistrationOptions,
): RegistryProject {
  const updated = {
    ...entry.project,
    ...(defaultLocation === undefined ? {} : { defaultLocation }),
    ...(items === undefined ? {} : { items: { ...entry.project.items, ...items } }),
  };
  const project = parseShape(
    registryProjectValue,
    updated,
    (detail) => new CliError(`Invalid companion selection for ${entry.key}: ${detail}`),
  );
  assertValidItems(registry, effectiveItems(project), entry);
  return project;
}

function workspaceStorageOf(
  mainWorktree: string,
  companion: CompanionEntry | undefined,
): WorkspaceStorage {
  const inCompanion =
    companion !== undefined && effectiveItems(companion.project).workspaceRuntime === "companion";
  return resolveWorkspaceStorage(
    { in: inCompanion ? "companion" : "project", mainWorktree, companionDir: companion?.dir },
    mainWorktree,
  );
}

/** Inspects the storage under its runtime lock, held while `use` runs. */
async function withWorkspaceState<T>(
  storage: WorkspaceStorage,
  use: (state: KnownWorkspaceState) => T | Promise<T>,
): Promise<T> {
  const run = () => use(inspectKnownWorkspaceState(storage.mainWorktree, storage.registryDir));
  if (!pathExists(storage.registryDir)) return run();
  return withRegistryLock(storage.mainWorktree, storage.registryDir, run);
}

/** Merges the selections into the raw entry, so its unknown and obsolete settings survive. */
function withSelections(
  raw: RawRegistryProject,
  { defaultLocation, items }: CompanionRegistrationOptions,
): RawRegistryProject {
  const rawItems = isPlainObject(raw.items) ? raw.items : {};
  return {
    ...raw,
    ...(defaultLocation === undefined ? {} : { defaultLocation }),
    ...(items === undefined || Object.keys(items).length === 0
      ? {}
      : { items: { ...rawItems, ...items } }),
  };
}

function requireMainWorktree(cwd: string): string {
  const mainWorktree = findMainWorktree(cwd);
  if (mainWorktree === undefined)
    throw new CliError("A companion needs a git repository with a main worktree.");
  return mainWorktree;
}

function assertRegisteredDir(entry: CompanionEntry, dirOption: string, roots: LayoutRoots): void {
  const dir = companionDir(checkDirOption(dirOption), roots);
  if (dir === entry.dir) return;
  throw new CliError(
    `--dir resolves to ${dir}, but ${entry.key} is registered with the companion directory ` +
      `${entry.dir}.`,
  );
}

function checkDirOption(dirOption: string): string {
  return parseShape(dirValue, dirOption, (detail) => new CliError(`Invalid --dir: ${detail}`));
}

function newEntry(
  registry: Registry,
  mainWorktree: string,
  roots: LayoutRoots,
  dirOption: string | undefined,
  registered: RegistryEntry | undefined,
): CompanionEntry {
  const key = registered?.key ?? userPathOf(mainWorktree, roots.realHome);
  const dirValue =
    dirOption === undefined
      ? companionName(mainWorktree, roots.realHome)
      : checkDirOption(dirOption);
  const project: RegistryProject = { ...registered?.project, dir: dirValue };
  const dir = companionDir(dirValue, roots);
  assertCompanionDirBounds(registry, { key, project, dir }, mainWorktree, roots);
  return { key, project, dir };
}

function userPathOf(path: string, realHome: string): string {
  if (path === realHome) return "~";
  return isSameOrInside(path, realHome) ? `~/${relative(realHome, path)}` : path;
}

function isSameOrInside(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(ancestor.endsWith(sep) ? ancestor : ancestor + sep);
}

/** The default `dir` of `companion register`. */
function companionName(mainWorktree: string, realHome: string): string {
  const name =
    mainWorktree !== realHome && isSameOrInside(mainWorktree, realHome)
      ? relative(realHome, mainWorktree)
      : mainWorktree.slice(1);
  return name.replaceAll("/", "_");
}

/**
 * Fails when deleting the companion directory could delete the companions root, the home
 * directory, the project, or another key's companion directory.
 */
function assertCompanionDirBounds(
  registry: Registry,
  { key, dir }: CompanionEntry,
  mainWorktree: string,
  roots: LayoutRoots,
): void {
  const { realHome, companionsRoot } = roots;
  assertNotAncestor(dir, companionsRoot, "the companions root");
  assertNotAncestor(dir, realHome, "the home directory");
  assertDisjoint(dir, mainWorktree, "the project");
  for (const [otherDir, keys] of keysByCompanionDir(registry, roots)) {
    const others = keys.filter((k) => k !== key).join(", ");
    if (others === "") continue;
    if (otherDir === dir)
      throw new CliError(`The companion directory ${dir} is already used by ${others}.`);
    assertDisjoint(dir, otherDir, `the companion directory of ${others}`);
  }
}

function assertDisjoint(dir: string, other: string, label: string): void {
  assertNotAncestor(dir, other, label);
  if (isSameOrInside(dir, other)) throw boundsError(dir, "is inside", other, label);
}

function assertNotAncestor(dir: string, other: string, label: string): void {
  if (isSameOrInside(other, dir))
    throw boundsError(dir, dir === other ? "is" : "contains", other, label);
}

function boundsError(dir: string, relation: string, other: string, label: string): CliError {
  return new CliError(`The companion directory ${dir} ${relation} ${other}, ${label}.`);
}

function keysByCompanionDir(registry: Registry, roots: LayoutRoots): Map<string, string[]> {
  const keysByDir = new Map<string, string[]>();
  for (const [key, project] of Object.entries(registry.projects)) {
    if (project.dir === undefined) continue;
    const dir = companionDir(project.dir, roots);
    keysByDir.set(dir, [...(keysByDir.get(dir) ?? []), key]);
  }
  return keysByDir;
}

function writeRegistry(registry: Registry, projects: Record<string, RawRegistryProject>): void {
  const { path } = registry;
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.tmp`;
  const file: RawRegistryFile = { ...registry.raw, projects };
  writeFileSync(tmpPath, `${JSON.stringify(file, undefined, 2)}\n`);
  renameSync(tmpPath, path);
}

export interface CompanionUnregistration {
  registry: string;
  key: string;
  /** Absolute. */
  dir: string;
  /** `undefined` when the directory is missing. */
  empty?: boolean;
  removed: boolean;
  /** `removeDir` kept the directory: it is outside the companions root. */
  keptOutsideRoot: boolean;
  assistant: AssistantProjectSettings | null;
  retainedRuntimePaths: string[];
}

/**
 * Removes the companion fields, preserving an independent profile selection. With `removeDir`,
 * removes its directory inside the companions root: a non-empty one requires `force`.
 * Fails before any change.
 */
export async function unregisterCompanion(
  cwd: string,
  ctx: LayoutContext,
  options: { removeDir: boolean; force: boolean },
): Promise<CompanionUnregistration> {
  const path = registryPath(ctx.alignfirstHome);
  const claim = { pid: process.pid, token: randomUUID() };
  const mainWorktree = requireMainWorktree(cwd);
  let original: string | undefined;
  const { key, storage } = await withCompanionRegistryLock(path, () => {
    const registry = readRegistry(ctx.alignfirstHome);
    const entry = registry && findEntry(registry, mainWorktree, realOrResolved(ctx.home));
    if (!registry || !entry) throw new CliError(`${mainWorktree} is not registered in ${path}.`);
    const companion = resolveCompanion(registry, entry, layoutRootsOf(ctx));
    if (companion === null) throw new CliError(`${entry.key} has no companion in ${path}.`);
    assertNoCompanionRemoval(entry);
    const selected = workspaceStorageOf(mainWorktree, { ...entry, dir: companion.dir });
    original = readFileSync(path, "utf8");
    // The claim comes last: a failure after it, inside this hold, would leave it active.
    writeRegistry(registry, {
      ...registry.raw.projects,
      [entry.key]: { ...registry.raw.projects[entry.key], removalClaim: claim },
    });
    return { key: entry.key, storage: selected };
  });
  try {
    const state = await withWorkspaceState(storage, (inspected) => inspected);
    if (state.requiresCleanup)
      throw new CliError(
        "Companion still owns workspace resources or incomplete cleanup. Complete teardown/removal under the current selection before unregistering, including with --force.",
      );
    const removal = await withCompanionRegistryLock(path, () => {
      const registry = readRegistry(ctx.alignfirstHome);
      if (registry?.projects[key]?.removalClaim?.token !== claim.token)
        throw new CliError("Companion removal ownership lost.");
      return planCompanionUnregistration(
        mainWorktree,
        ctx,
        options,
        state.retainedWorktrees.map(
          (worktree) => resolveWorkspaceStorage(storage, worktree).runtimeDir,
        ),
      );
    });
    if (removal.removed) rmSync(removal.dir, { recursive: true, force: true });
    await withCompanionRegistryLock(path, () => {
      const registry = readRegistry(ctx.alignfirstHome);
      if (registry?.projects[key]?.removalClaim?.token !== claim.token)
        throw new CliError("Companion removal ownership lost.");
      const projects = { ...registry.raw.projects };
      const {
        dir: _dir,
        items: _items,
        defaultLocation: _default,
        removalClaim: _claim,
        ...remaining
      } = projects[key];
      if (registry.projects[key].assistant) projects[key] = renameLegacyEntryKeys(remaining);
      else delete projects[key];
      writeRegistry(registry, projects);
    });
    return removal;
  } finally {
    await withCompanionRegistryLock(path, () => {
      const registry = readRegistry(ctx.alignfirstHome);
      if (registry?.projects[key]?.removalClaim?.token !== claim.token) return;
      const raw = { ...registry.raw.projects[key] };
      delete raw.removalClaim;
      const projects = { ...registry.raw.projects, [key]: raw };
      const restored = { ...registry.raw, projects };
      if (
        original !== undefined &&
        JSON.stringify(JSON.parse(original)) === JSON.stringify(restored)
      ) {
        const temporary = `${path}.${randomUUID()}.tmp`;
        writeFileSync(temporary, original);
        renameSync(temporary, path);
      } else writeRegistry(registry, projects);
    });
  }
}

function planCompanionUnregistration(
  mainWorktree: string,
  ctx: LayoutContext,
  { removeDir, force }: { removeDir: boolean; force: boolean },
  retainedRuntimePaths: string[],
): CompanionUnregistration {
  const roots = layoutRootsOf(ctx);
  const path = registryPath(ctx.alignfirstHome);
  const registry = readRegistry(ctx.alignfirstHome);
  const entry = registry && findEntry(registry, mainWorktree, roots.realHome);
  if (!registry || entry === undefined)
    throw new CliError(`${mainWorktree} is not registered in ${path}.`);
  if (entry.project.dir === undefined)
    throw new CliError(`${entry.key} has no companion in ${path}.`);
  const dir = companionDir(entry.project.dir, roots);
  const companionEntry = { ...entry, dir };
  const entries = pathExists(dir) ? readdirSync(dir) : undefined;
  if (removeDir) assertNotAncestor(dir, roots.companionsRoot, "the companions root");
  const deletable = removeDir && isSameOrInside(dir, roots.companionsRoot);
  if (deletable)
    assertRemovableDir(registry, companionEntry, entries, { force, mainWorktree, roots });
  const assistant = entry.project.assistant ?? null;
  const removed = deletable && entries !== undefined;
  return {
    registry: path,
    key: entry.key,
    dir,
    empty: entries && entries.length === 0,
    removed,
    keptOutsideRoot: removeDir && !deletable && entries !== undefined,
    assistant,
    retainedRuntimePaths: removed ? [] : retainedRuntimePaths,
  };
}

function assertNoCompanionRemoval(entry: RegistryEntry | undefined): void {
  const claim = entry?.project.removalClaim;
  if (claim && processAlive(claim.pid))
    throw new CliError("Companion removal is in progress. Retry after it completes.");
}

/** Called inside the selected runtime lock. It only reads the companion registry. */
export function assertCompanionLifecycleAdmission(
  ctx: LayoutContext,
  selected: ProjectLayout,
): void {
  const registry = readRegistry(ctx.alignfirstHome);
  const roots = layoutRootsOf(ctx);
  const entry = registry && findEntry(registry, selected.storage.mainWorktree, roots.realHome);
  assertNoCompanionRemoval(entry);
  const current = registry && entry ? resolveCompanion(registry, entry, roots) : null;
  if (
    current?.dir !== selected.companion?.dir ||
    ITEM_NAMES.some((item) => current?.items[item] !== selected.companion?.items[item])
  )
    throw new CliError(
      "Companion selection changed during workspace admission. Retry with the current selection; clean old resources before manually changing registration.",
    );
}

function assertRemovableDir(
  registry: Registry,
  entry: CompanionEntry,
  entries: string[] | undefined,
  { force, mainWorktree, roots }: { force: boolean; mainWorktree: string; roots: LayoutRoots },
): void {
  assertCompanionDirBounds(registry, entry, mainWorktree, roots);
  const { dir } = entry;
  if (force || entries === undefined || entries.length === 0) return;
  throw new CliError(
    `The companion directory ${dir} is not empty: ${entries.sort().join(", ")}. ` +
      "Add --force to delete it.",
  );
}

/** The registry keys that name no git main worktree: they match nothing. */
export function strayRegistryKeys(ctx: LayoutContext): string[] {
  const registry = readRegistry(ctx.alignfirstHome);
  if (registry === undefined) return [];
  const realHome = realOrResolved(ctx.home);
  return Object.keys(registry.projects).filter((key) => {
    const path = normalizePath(key, realHome);
    return !existsSync(path) || findMainWorktree(path) !== path;
  });
}

/** The companion directories shared by several registry keys, with those keys. */
export function sharedCompanionDirs(ctx: LayoutContext): { dir: string; keys: string[] }[] {
  const registry = readRegistry(ctx.alignfirstHome);
  if (registry === undefined) return [];
  return [...keysByCompanionDir(registry, layoutRootsOf(ctx))]
    .filter(([, keys]) => keys.length > 1)
    .map(([dir, keys]) => ({ dir, keys }));
}

export interface NestedCompanionDir {
  dir: string;
  keys: string[];
  outerDir: string;
  outerKeys: string[];
}

/** The companion directories inside another companion directory of the registry. */
export function nestedCompanionDirs(ctx: LayoutContext): NestedCompanionDir[] {
  const registry = readRegistry(ctx.alignfirstHome);
  if (registry === undefined) return [];
  const dirs = [...keysByCompanionDir(registry, layoutRootsOf(ctx))];
  return dirs.flatMap(([dir, keys]) =>
    dirs
      .filter(([outerDir]) => outerDir !== dir && isSameOrInside(dir, outerDir))
      .map(([outerDir, outerKeys]) => ({ dir, keys, outerDir, outerKeys })),
  );
}
