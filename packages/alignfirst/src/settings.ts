import { MAX_DEV_DURATION_MINUTES } from "@alignfirst/workspace/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { type AlignfirstHome, alignfirstHomeLabel } from "./alignfirst-home.js";
import { ASSISTANT_HARNESS_VARIABLE } from "./assistant/harness-variables.js";
import { CliError } from "./cli-error.js";
import {
  CODE_SETTING_KEYS,
  type CodeSettings,
  codingProfileProblem,
  PROFILE_WARNING_PATH,
  type Profile,
  profileShape,
  resolveProfileDirectories,
  retiredCodeSettingHint,
} from "./code/code-settings.js";
import type { CommandFormContext } from "./command-form.js";
import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import {
  boolean,
  type Check,
  integerBetween,
  isPlainObject,
  literal,
  matching,
  nonblankString,
  nonEmptyString,
  nonNegativeNumber,
  object,
  optional,
  parseShape,
  positiveNumber,
  shapeError,
} from "./json-shape.js";
import { settingField, warnUnknownSetting } from "./settings-warning.js";

export const CLI_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;
// compat(aligndev): remove in v1
export const LEGACY_SETTINGS_FILE = "aligndev.settings.json";

const SETTINGS_FILE = "settings.json";
const SETTINGS_LABEL = "alignfirst global";
const ROOT_KEYS = [
  "cliVersion",
  "autoUpdate",
  "preferInstalled",
  "manageSkills",
  "awareness",
  "ticketHandover",
  "code",
  "devServer",
  "project",
  "sync",
  "watch",
];
const DEV_SERVER_KEYS = ["defaultMaxDurationMinutes"];
const PROJECT_KEYS = ["root"];
const SYNC_KEYS = ["archiveDays", "retryMs"];
const WATCH_KEYS = ["judge"];
// compat(aligndev): remove in v1
const LEGACY_ROOT_KEYS = ["cliVersion", "projectsRoot", "code"];

/** A loaded settings file. */
export interface LoadedSettings {
  path: string;
  /**
   * The diagnostic of a file that is not valid JSON or holds no object: the CLI refuses to run on
   * it, through `assertSettingsFilesValid`.
   */
  invalidFile?: string;
  /** The parts that the load ignored, each with the diagnostic printed as its warning. */
  ignored: IgnoredSetting[];
}

/** The document of the `settings.json` of the AlignFirst home, loaded once per invocation. */
export interface Settings extends LoadedSettings {
  cliVersion?: string;
  /** The installed CLI updates itself. */
  autoUpdate?: boolean;
  /** A package-runner call runs the installed CLI. */
  preferInstalled?: boolean;
  /** AlignFirst installs and updates its skills; absent means `true`. */
  manageSkills?: boolean;
  /** The regular check of assistants and agents; absent means `false`. */
  awareness?: boolean;
  /** Whether an interactive session hands tickets over by itself; absent means `"auto"`. */
  ticketHandover?: TicketHandover;
  /** Present when the file holds the section as an object. */
  code?: CodeSettings;
  devServer?: DevServerSettings;
  project?: ProjectSettings;
  sync?: SyncSettings;
  watch?: WatchSettings;
}

export type TicketHandover = "auto" | "manual";

export interface DevServerSettings {
  defaultMaxDurationMinutes?: number;
}

export interface ProjectSettings {
  root?: ProjectsRoot;
}

export interface ProjectsRoot {
  /** Absolute. */
  path: string;
  /** As written in the file. */
  written: string;
}

export interface SyncSettings {
  archiveDays?: number;
  retryMs?: number;
}

export interface WatchSettings {
  /** The judge of every command watch added without `--judge-profile`. */
  judge?: ProfileChoice;
}

/** A profile of `code.profiles` and, optionally, one of the models it accepts. */
export interface ProfileChoice {
  profile: string;
  model?: string;
}

export interface IgnoredSetting {
  /** The ignored part: a key path of `settings.json`, such as `code.profiles.work`. */
  property: string;
  /** `invalid setting <field> in <path>: <reason>`. */
  diagnostic: string;
}

/**
 * The `code` and `project` settings of the assistant commands. `path` is `settings.json`, or the
 * old file while it is in use; `ignored` holds the ignored parts of `code` and `project` there.
 */
export interface AssistantSettings extends LoadedSettings {
  code: CodeSettings;
  projectRoot?: ProjectsRoot;
}

export interface AssistantSettingsSource {
  settings: AssistantSettings;
  /** The settings come from `aligndev.settings.json`. */
  legacy: boolean;
}

/** The parts of the command context that the settings use and cache. */
export type SettingsContext = Pick<
  CommandContext,
  "home" | "alignfirstHome" | "form" | "settings" | "assistantSettings"
>;

/** The document of the `settings.json` of the AlignFirst home, loaded once per invocation. */
export function settingsOf(ctx: SettingsContext): Settings {
  ctx.settings ??= loadSettings(ctx);
  return ctx.settings;
}

/**
 * The setting `awareness`: the regular check of assistants and agents is enabled. An invalid value,
 * of which the load has warned, counts as `false`: a guide renders without the check.
 */
export function awarenessOf(ctx: SettingsContext): boolean {
  return settingsOf(ctx).awareness === true;
}

/** The setting `ticketHandover`. An invalid value, of which the load has warned, counts as `"manual"`. */
export function ticketHandoverOf(ctx: SettingsContext): TicketHandover {
  const settings = settingsOf(ctx);
  if (settings.ignored.some(({ property }) => property === "ticketHandover")) return "manual";
  return settings.ticketHandover ?? "auto";
}

/** The `code` and `project` settings of the assistant commands; warns when they come from the old file. */
export function assistantSettingsOf(ctx: SettingsContext): AssistantSettings {
  const loaded = ctx.assistantSettings !== undefined;
  const { settings, legacy } = loadAssistantSettings(ctx);
  if (legacy && !loaded) {
    const homeLabel = alignfirstHomeLabel(ctx.alignfirstHome);
    console.warn(
      `Warning: ${homeLabel}/${LEGACY_SETTINGS_FILE} is deprecated. Move its content to ` +
        `${homeLabel}/${SETTINGS_FILE}: see \`${ctx.form} setup guide upgrade\`.`,
    );
  }
  return settings;
}

/** The resolution of `assistantSettingsOf`, without the deprecation warning. */
export function loadAssistantSettings(ctx: SettingsContext): AssistantSettingsSource {
  ctx.assistantSettings ??= resolveAssistantSettings(ctx);
  return ctx.assistantSettings;
}

/**
 * Fails when `settings.json`, or the old file while it is in use, is not valid JSON or holds no
 * object. Only the read-only commands that diagnose the file run without this check.
 */
export function assertSettingsFilesValid(ctx: SettingsContext): void {
  const problem = invalidSettingsFile(ctx);
  if (problem === undefined) return;
  throw new CliError(
    `Error: ${problem}. Fix it: until then, only --help, --version, the help of each command, ` +
      "doctor, config, setup, setup guide, setup status, code status, assistant status and " +
      "assistant tree run. " +
      `See \`${ctx.form} setup guide settings\`.`,
  );
}

/**
 * The diagnostic of the invalid settings file in use, if any, for the check and `doctor`. It parses
 * without validating, so a command that reads no settings prints no warning.
 */
export function invalidSettingsFile(ctx: SettingsContext): string | undefined {
  const path = settingsFilePath(ctx.alignfirstHome);
  const document = existsSync(path) ? parseDocument(path) : { value: {} };
  if ("problem" in document) return invalidFileDiagnostic(path, document.problem);
  // compat(aligndev): remove in v1
  const legacyPath = join(ctx.alignfirstHome.path, LEGACY_SETTINGS_FILE);
  if ("code" in document.value || "project" in document.value || !existsSync(legacyPath)) return;
  const legacy = parseDocument(legacyPath);
  return "problem" in legacy ? invalidFileDiagnostic(legacyPath, legacy.problem) : undefined;
}

export interface ReleaseSettings {
  cliVersion?: string;
  autoUpdate: boolean;
  preferInstalled: boolean;
}

/** Read without validation warnings: the release that runs the command prints them. */
export function peekReleaseSettings(alignfirstHome: AlignfirstHome): ReleaseSettings {
  const document = peekDocument(alignfirstHome);
  if ("problem" in document) return { autoUpdate: false, preferInstalled: false };
  const { cliVersion, autoUpdate, preferInstalled } = document.value;
  return {
    ...(typeof cliVersion === "string" && CLI_VERSION_PATTERN.test(cliVersion)
      ? { cliVersion }
      : {}),
    autoUpdate: autoUpdate === true,
    preferInstalled: preferInstalled === true,
  };
}

/** `manageSkills`, read without validation warnings; undefined when it is invalid or unreadable. */
export function peekManageSkills(alignfirstHome: AlignfirstHome): boolean | undefined {
  const document = peekDocument(alignfirstHome);
  if ("problem" in document) return;
  const { manageSkills = true } = document.value;
  return typeof manageSkills === "boolean" ? manageSkills : undefined;
}

function peekDocument(alignfirstHome: AlignfirstHome): ParsedDocument {
  const path = settingsFilePath(alignfirstHome);
  return existsSync(path) ? parseDocument(path) : { value: {} };
}

export function settingsFilePath(alignfirstHome: AlignfirstHome): string {
  return join(alignfirstHome.path, SETTINGS_FILE);
}

/** Throws the diagnostic of `property` when the load ignored it or a section that holds it. */
export function assertSettingValid(settings: LoadedSettings, property: string): void {
  const part = settings.ignored.find((ignored) => isWithin(property, ignored.property));
  if (part !== undefined) throw new CliError(`Error: ${part.diagnostic}`);
}

/** Throws the diagnostic of any ignored part inside `property`, or of a section that holds it. */
export function assertSectionValid(settings: LoadedSettings, property: string): void {
  const part = ignoredPartOf(settings, property);
  if (part !== undefined) throw new CliError(`Error: ${part.diagnostic}`);
}

/** The first ignored part inside `property`, or the ignored section that holds it. */
export function ignoredPartOf(
  settings: LoadedSettings,
  property: string,
): IgnoredSetting | undefined {
  return settings.ignored.find(
    (ignored) => isWithin(property, ignored.property) || isWithin(ignored.property, property),
  );
}

/** The property of the profile `name`, for `assertSettingValid`. */
export function profileProperty(name: string): string {
  return settingField("code.profiles", name);
}

/** The project root; fails when the load ignored it. */
export function projectRootOf(settings: AssistantSettings): ProjectsRoot | undefined {
  assertSettingValid(settings, "project.root");
  return settings.projectRoot;
}

/** The project root, required. */
export function requireProjectRoot(settings: AssistantSettings): ProjectsRoot {
  const root = projectRootOf(settings);
  if (root !== undefined) return root;
  throw new CliError(`Error: project.root is missing from ${settings.path}.`);
}

function isWithin(property: string, ancestor: string): boolean {
  return (
    property === ancestor ||
    property.startsWith(`${ancestor}.`) ||
    property.startsWith(`${ancestor}[`)
  );
}

function resolveAssistantSettings(ctx: SettingsContext): AssistantSettingsSource {
  const settings = settingsOf(ctx);
  // compat(aligndev): remove in v1
  const legacyPath = legacySettingsPathInUse(ctx, settings);
  if (legacyPath !== undefined)
    return { settings: loadLegacySettings(ctx, legacyPath), legacy: true };
  return {
    settings: {
      path: settings.path,
      ...(settings.invalidFile === undefined ? {} : { invalidFile: settings.invalidFile }),
      code: settings.code ?? {},
      ...(settings.project?.root === undefined ? {} : { projectRoot: settings.project.root }),
      ignored: settings.ignored.filter(
        ({ property }) => isWithin(property, "code") || isWithin(property, "project"),
      ),
    },
    legacy: false,
  };
}

/** The old file, while `settings.json` defines neither `code` nor `project`. */
// compat(aligndev): remove in v1
function legacySettingsPathInUse(ctx: SettingsContext, settings: Settings): string | undefined {
  const path = join(ctx.alignfirstHome.path, LEGACY_SETTINGS_FILE);
  return !definesAssistantSettings(settings) && existsSync(path) ? path : undefined;
}

/** A key counts as defined when it is present, valid or not; an invalid file defines them all. */
function definesAssistantSettings(settings: Settings): boolean {
  return (
    settings.invalidFile !== undefined ||
    settings.code !== undefined ||
    settings.project !== undefined ||
    settings.ignored.some(({ property }) => property === "code" || property === "project")
  );
}

/** The state of one file load: its diagnostics accumulate in `ignored`. */
interface FileLoad extends CommandFormContext {
  path: string;
  /** Expands `~/`. */
  home: string;
  /** Names the file in the unknown-key warnings. */
  label: string;
  ignored: IgnoredSetting[];
  invalidFile?: string;
}

function loadSettings(ctx: SettingsContext): Settings {
  const load = newFileLoad(ctx, settingsFilePath(ctx.alignfirstHome), SETTINGS_LABEL);
  const raw = readDocument(load);
  if (raw === undefined) return loadedFile(load);
  warnUnknownKeys(load, raw, "", ROOT_KEYS);
  const cliVersion = readValue(load, "cliVersion", matching(CLI_VERSION_PATTERN), raw.cliVersion);
  const autoUpdate = readValue(load, "autoUpdate", boolean, raw.autoUpdate);
  const preferInstalled = readValue(load, "preferInstalled", boolean, raw.preferInstalled);
  const manageSkills = readValue(load, "manageSkills", boolean, raw.manageSkills);
  const awareness = readValue(load, "awareness", boolean, raw.awareness);
  const ticketHandover = readValue(
    load,
    "ticketHandover",
    literal("auto", "manual"),
    raw.ticketHandover,
  );
  const code = readCode(load, raw.code);
  const devServer = readSection(load, "devServer", DEV_SERVER_KEYS, raw.devServer);
  const project = readSection(load, "project", PROJECT_KEYS, raw.project);
  const root = project && readProjectsRoot(load, "project.root", "project.root", project.root);
  const sync = readSection(load, "sync", SYNC_KEYS, raw.sync);
  const watch = readSection(load, "watch", WATCH_KEYS, raw.watch);
  return {
    path: load.path,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(autoUpdate === undefined ? {} : { autoUpdate }),
    ...(preferInstalled === undefined ? {} : { preferInstalled }),
    ...(manageSkills === undefined ? {} : { manageSkills }),
    ...(awareness === undefined ? {} : { awareness }),
    ...(ticketHandover === undefined ? {} : { ticketHandover }),
    ...(code === undefined ? {} : { code }),
    ...(devServer === undefined ? {} : { devServer: readDevServer(load, devServer) }),
    ...(project === undefined ? {} : { project: root === undefined ? {} : { root } }),
    ...(sync === undefined ? {} : { sync: readSync(load, sync) }),
    ...(watch === undefined ? {} : { watch: readWatch(load, watch) }),
    ignored: load.ignored,
  };
}

function loadedFile(load: FileLoad): LoadedSettings {
  return {
    path: load.path,
    ignored: load.ignored,
    ...(load.invalidFile === undefined ? {} : { invalidFile: load.invalidFile }),
  };
}

function newFileLoad(ctx: SettingsContext, path: string, label: string): FileLoad {
  const { home, alignfirstHome, form } = ctx;
  return { path, home, alignfirstHome, form, label, ignored: [] };
}

/** The object of the file, or undefined when it is absent or invalid, recorded in `invalidFile`. */
function readDocument(load: FileLoad): Record<string, unknown> | undefined {
  if (!existsSync(load.path)) return;
  const document = parseDocument(load.path);
  if ("value" in document) return document.value;
  load.invalidFile = invalidFileDiagnostic(load.path, document.problem);
  return;
}

type ParsedDocument = { value: Record<string, unknown> } | { problem: string };

function parseDocument(path: string): ParsedDocument {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return {
      problem: error instanceof SyntaxError ? "must contain valid JSON" : errorMessage(error),
    };
  }
  return isPlainObject(value) ? { value } : { problem: "must contain an object" };
}

function invalidFileDiagnostic(path: string, problem: string): string {
  return `invalid settings file ${path}: ${problem}`;
}

function warnUnknownKeys(
  load: FileLoad,
  value: Record<string, unknown>,
  path: string,
  keys: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) warnUnknownSettingOf(load, path, key);
  }
}

function warnUnknownSettingOf(load: FileLoad, path: string, key: string): void {
  warnUnknownSetting(load.label, path, key, settingHint(load, path, key));
}

function settingHint(load: FileLoad, path: string, key: string): string | undefined {
  if (path !== "") return retiredCodeSettingHint(path, key, load);
  if (key === "platform")
    return (
      "platform is retired: the assistant's harness is resolved at each invocation " +
      `(see ${ASSISTANT_HARNESS_VARIABLE}). Remove it.`
    );
  if (key === "portRange")
    return (
      "portRange is retired: pass the bounds to `project free-ports --within <first>..<last>`, " +
      "and state a deployment's range in its own instructions. Remove it."
    );
  if (key === "projectsRoot" && load.label === SETTINGS_LABEL) return "Rename it to project.root.";
  return;
}

interface PartNames {
  /** The key of the ignored part, for `assertSettingValid`; defaults to `field`. */
  property?: string;
  /** The path of the part in the unknown-key warnings; defaults to `field`. */
  warningField?: string;
}

/** Runs `check` on one part; a failure ignores the part, with its warning. */
function readValue<T>(
  load: FileLoad,
  field: string,
  check: Check<T>,
  raw: unknown,
  { property = field, warningField = field }: PartNames = {},
): T | undefined {
  if (raw === undefined) return;
  try {
    return parseShape(
      (value) => check(value, field, warningField),
      raw,
      (detail) => new IgnoredPart(detail),
    );
  } catch (error) {
    if (!(error instanceof IgnoredPart)) throw error;
    const reason = error.message.startsWith(`${field} `)
      ? error.message.slice(field.length + 1)
      : error.message;
    return ignore(load, property, field, reason);
  }
}

class IgnoredPart extends Error {}

function ignore(load: FileLoad, property: string, field: string, reason: string): undefined {
  const diagnostic = `invalid setting ${field} in ${load.path}: ${reason}`;
  console.warn(`Warning: ignoring ${diagnostic}`);
  load.ignored.push({ property, diagnostic });
  return;
}

/** A section of known keys; its unknown keys warn. */
function readSection(
  load: FileLoad,
  field: string,
  keys: readonly string[],
  raw: unknown,
): Record<string, unknown> | undefined {
  const section = readValue(load, field, objectValue, raw);
  if (section !== undefined) warnUnknownKeys(load, section, field, keys);
  return section;
}

function objectValue(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw shapeError(path, "be an object");
  return value;
}

function readCode(load: FileLoad, raw: unknown): CodeSettings | undefined {
  const section = readSection(load, "code", CODE_SETTING_KEYS, raw);
  if (section === undefined) return;
  const fallbackProfile = readValue(
    load,
    "code.fallbackProfile",
    nonblankString,
    section.fallbackProfile,
  );
  const profiles = readProfiles(load, section.profiles);
  return {
    ...(fallbackProfile === undefined ? {} : { fallbackProfile }),
    ...(profiles === undefined ? {} : { profiles }),
  };
}

/** Each profile is validated alone: an invalid one is ignored whole. */
function readProfiles(load: FileLoad, raw: unknown): Record<string, Profile> | undefined {
  const section = readValue(load, "code.profiles", objectValue, raw);
  if (section === undefined) return;
  const shape = profileShape((path, key) => warnUnknownSettingOf(load, path, key), load.label);
  // `Object.fromEntries` keeps a profile named `__proto__` as an own property.
  return Object.fromEntries(
    Object.entries(section).flatMap(([name, value]) => {
      const profile = readProfile(load, name, value, shape);
      return profile === undefined ? [] : [[name, profile]];
    }),
  );
}

function readProfile(
  load: FileLoad,
  name: string,
  raw: unknown,
  shape: Check<Profile>,
): Profile | undefined {
  const field = profileProperty(name);
  const check: Check<Profile> = (value, path, warningPath) => {
    nonblankString(name, path);
    return shape(value, path, warningPath);
  };
  const profile = readValue(load, field, check, raw, { warningField: PROFILE_WARNING_PATH });
  if (profile === undefined || profile.harness === "openclaw") return profile;
  const problem = codingProfileProblem(profile, field);
  if (problem !== undefined) return ignore(load, field, field, problem);
  resolveProfileDirectories(profile, (written) => resolvePath(load, written));
  return profile;
}

function readDevServer(load: FileLoad, section: Record<string, unknown>): DevServerSettings {
  const defaultMaxDurationMinutes = readValue(
    load,
    "devServer.defaultMaxDurationMinutes",
    integerBetween(1, MAX_DEV_DURATION_MINUTES),
    section.defaultMaxDurationMinutes,
  );
  return defaultMaxDurationMinutes === undefined ? {} : { defaultMaxDurationMinutes };
}

function readProjectsRoot(
  load: FileLoad,
  field: string,
  property: string,
  raw: unknown,
): ProjectsRoot | undefined {
  const written = readValue(load, field, nonEmptyString, raw, { property });
  return written === undefined ? undefined : { path: resolvePath(load, written), written };
}

function readSync(load: FileLoad, section: Record<string, unknown>): SyncSettings {
  const archiveDays = readValue(load, "sync.archiveDays", positiveNumber, section.archiveDays);
  const retryMs = readValue(load, "sync.retryMs", nonNegativeNumber, section.retryMs);
  return {
    ...(archiveDays === undefined ? {} : { archiveDays }),
    ...(retryMs === undefined ? {} : { retryMs }),
  };
}

function readWatch(load: FileLoad, section: Record<string, unknown>): WatchSettings {
  const shape = object<ProfileChoice>(
    { profile: nonblankString, model: optional(nonblankString) },
    (path, key) => warnUnknownSettingOf(load, path, key),
  );
  const judge = readValue(load, "watch.judge", shape, section.judge);
  return judge === undefined ? {} : { judge };
}

/** `~/` expands to the home; a relative path resolves against the directory of the file. */
function resolvePath(load: FileLoad, written: string): string {
  if (written.startsWith("~/")) return join(load.home, written.slice(2));
  return isAbsolute(written) ? written : resolve(dirname(load.path), written);
}

/**
 * The former shape: `cliVersion`, ignored without validation, `projectsRoot`, read as
 * `project.root`, and `code`.
 */
// compat(aligndev): remove in v1
function loadLegacySettings(ctx: SettingsContext, path: string): AssistantSettings {
  const load = newFileLoad(ctx, path, LEGACY_SETTINGS_FILE);
  const raw = readDocument(load);
  if (raw === undefined) return { ...loadedFile(load), code: {} };
  warnUnknownKeys(load, raw, "", LEGACY_ROOT_KEYS);
  const projectRoot = readProjectsRoot(load, "projectsRoot", "project.root", raw.projectsRoot);
  const code = readCode(load, raw.code);
  return {
    path,
    code: code ?? {},
    ...(projectRoot === undefined ? {} : { projectRoot }),
    ignored: load.ignored,
  };
}
