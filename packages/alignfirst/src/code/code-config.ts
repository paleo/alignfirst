import { resolve } from "node:path";

import { ALIGNFIRST_HOME_VARIABLE, type AlignfirstHome } from "../alignfirst-home.js";
import { type AssistantHarness, resolveAssistantHarness } from "../assistant/harness.js";
import {
  AGENT_ID_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  DELEGATED_AGENT_VARIABLE,
  DISPATCHED_VARIABLE,
  DISPATCHER_VARIABLE,
} from "../assistant/harness-variables.js";
import type { CommandContext } from "../context.js";
import { listOf } from "../format.js";
import { storageVariable } from "../harness/harness.js";
import { isOpenclawProfile, type OpenclawProfile } from "../harness/openclaw/openclaw-profile.js";
import {
  ASSISTANT_RUNNER_IDS,
  CODING_AGENT_IDS,
  type CodingAgentId,
  codingAgent,
  type HarnessId,
  isCodingAgentId,
  isQuotaSource,
  QUOTA_SOURCE_IDS,
  type QuotaSource,
} from "../harness/registry.js";
import type { AssistantProjectSettings } from "../project-layout.js";
import {
  type AssistantSettings,
  assertSectionValid,
  assertSettingValid,
  ignoredPartOf,
  profileProperty,
} from "../settings.js";
import type { CodingProfile, Profile, QuotaSettings } from "./code-settings.js";
import { NO_DECLARED_MODEL, resolveModels } from "./models.js";
import { buildAgentEnv } from "./run-agent.js";

export interface CodeConfig extends CodingProfile {
  profile: string | null;
  /** The settings file that holds the profile: `settings.json`, or the old file while in use. */
  settingsPath: string;
  skipPermissions: boolean;
  unset: string[];
  childEnv: NodeJS.ProcessEnv;
}

export type ResolvedQuota = { source: "none" } | { source: QuotaSource; env: NodeJS.ProcessEnv };

export function resolveQuotaConfig(code: CodeConfig, callerEnv: NodeJS.ProcessEnv): ResolvedQuota {
  const { harness, quota } = code;
  if (quota?.source === "none") return { source: "none" };
  if (quota === undefined) {
    if (!isQuotaSource(harness)) {
      throw new Error(
        `${codingAgent(harness).name} account quota is unsupported without explicit configuration: ` +
          `set quota.source to ${listOf(QUOTA_SOURCE_IDS, "or")}, or none to disable it.`,
      );
    }
    return { source: harness, env: code.childEnv };
  }
  return {
    source: quota.source,
    env: buildNativeEnv(callerEnv, quota, quota.source),
  };
}

/** The caller's environment, adjusted by the directory, `env` and `unset` of the settings. */
export function buildNativeEnv(
  callerEnv: NodeJS.ProcessEnv,
  settings: CodingProfile | QuotaSettings,
  agent: CodingAgentId,
  required: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const variable = storageVariable(codingAgent(agent));
  const overrides = { ...settings.env };
  const unset = settings.unset ?? [];
  if (variable === undefined) return buildAgentEnv(callerEnv, unset, overrides, required);
  if (typeof settings.configDir === "string") overrides[variable] = settings.configDir;
  const removals = settings.configDir === null ? [...unset, variable] : unset;
  return buildAgentEnv(callerEnv, removals, overrides, required);
}

export interface ProfileSelection {
  project?: AssistantProjectSettings | null;
  explicit?: string;
  // Names the source of `explicit` in its errors; `--profile` by default.
  explicitOrigin?: string;
  recorded?: string | null;
  // Set for an AlignFirst Assistant run; absent for a coding agent.
  assistant?: AssistantLaunch;
  // Set for a run of `alignfirst code`; absent for an agent without an address, such as a judge.
  agentId?: string;
}

// What the environment of an AlignFirst Assistant run carries.
export interface AssistantLaunch {
  id: string;
  dispatcher: boolean;
  // The supervisor of a dispatcher runs the assistant on a ticket.
  dispatched: boolean;
}

export interface NamedProfile<T extends Profile = Profile> {
  name: string;
  profile: T;
}

/** Its AlignFirst home is required: without it, the child would run on the default home. */
export type LaunchCaller = Pick<CommandContext, "env" | "alignfirstHome">;

export function resolveCodeConfig(
  settings: AssistantSettings,
  { env, alignfirstHome }: LaunchCaller,
  selection: ProfileSelection = {},
): CodeConfig {
  const assistant = resolveAssistantHarness(env);
  validateReferences(settings);
  const { name, profile } =
    selection.assistant === undefined
      ? selectProfile(settings, env, assistant, selection)
      : selectAssistantProfile(settings, env, assistant, selection);
  if (selection.assistant !== undefined) checkAssistantHarness(profile, name);
  checkDefaultModel(profile, settings.path, name);
  return {
    ...profile,
    profile: name ?? null,
    settingsPath: settings.path,
    skipPermissions: profile.skipPermissions ?? false,
    unset: profile.unset ?? [],
    childEnv: buildNativeEnv(
      env,
      profile,
      profile.harness,
      requiredVariables(profile.harness, alignfirstHome, selection),
    ),
  };
}

// The values of the harness, the AlignFirst home of the launcher when it comes from the variable,
// and the role of the child, over everything else.
function requiredVariables(
  harness: CodingAgentId,
  alignfirstHome: AlignfirstHome,
  { assistant, agentId }: ProfileSelection,
): Record<string, string> {
  const common = {
    ...codingAgent(harness).launch.env,
    ...(alignfirstHome.fromVariable ? { [ALIGNFIRST_HOME_VARIABLE]: alignfirstHome.path } : {}),
  };
  if (assistant === undefined) {
    return {
      ...common,
      [DELEGATED_AGENT_VARIABLE]: "1",
      ...(agentId === undefined ? {} : { [AGENT_ID_VARIABLE]: agentId }),
    };
  }
  return {
    ...common,
    [ASSISTANT_ID_VARIABLE]: assistant.id,
    ...(assistant.dispatcher ? { [DISPATCHER_VARIABLE]: "1" } : {}),
    ...(assistant.dispatched ? { [DISPATCHED_VARIABLE]: "1" } : {}),
  };
}

function validateReferences(settings: AssistantSettings): void {
  const enabled = enabledProfiles(settings);
  const coding = enabled.filter(isCodingProfile);
  for (const agent of CODING_AGENT_IDS) {
    const defaults = coding.filter(
      ({ profile }) => profile.harness === agent && profile.default === true,
    );
    if (defaults.length > 1)
      throw invalidConfig(
        settings.path,
        `multiple default: true profiles for ${agent}: ${quotedNames(defaults)}; ` +
          `leave only one default: true for ${agent}`,
      );
  }
  const openclaw = enabled.filter(isOpenclawEntry);
  if (openclaw.length > 1)
    throw invalidConfig(
      settings.path,
      `multiple enabled openclaw profiles: ${quotedNames(openclaw)}; keep only one enabled`,
    );
  for (const { name, profile } of enabled) {
    if (profile.defaultAgentProfile !== undefined)
      namedProfile(settings, profile.defaultAgentProfile, defaultAgentOrigin(name));
  }
  if (settings.code.fallbackProfile !== undefined)
    namedProfile(settings, settings.code.fallbackProfile, "code.fallbackProfile");
}

// A disabled profile is absent for the CLI.
function enabledProfiles(settings: AssistantSettings): NamedProfile[] {
  return Object.entries(settings.code.profiles ?? {})
    .filter(([, profile]) => profile.disabled !== true)
    .map(([name, profile]) => ({ name, profile }));
}

export function enabledCodingProfiles(settings: AssistantSettings): NamedProfile<CodingProfile>[] {
  return enabledProfiles(settings).filter(isCodingProfile);
}

/** The profile named by `profile`, else every enabled coding profile, else the built-in one. */
export function coveredProfiles(
  settings: AssistantSettings,
  caller: LaunchCaller,
  profile: string | undefined,
): CodeConfig[] {
  if (profile !== undefined) return [resolveCodeConfig(settings, caller, { explicit: profile })];
  const named = enabledCodingProfiles(settings);
  if (named.length === 0) return [resolveCodeConfig(settings, caller)];
  return named.map(({ name }) => resolveCodeConfig(settings, caller, { explicit: name }));
}

function isCodingProfile(entry: NamedProfile): entry is NamedProfile<CodingProfile> {
  return !isOpenclawProfile(entry.profile);
}

function isOpenclawEntry(entry: NamedProfile): entry is NamedProfile<OpenclawProfile> {
  return isOpenclawProfile(entry.profile);
}

function quotedNames(entries: NamedProfile[]): string {
  return entries.map(({ name }) => JSON.stringify(name)).join(", ");
}

function defaultAgentOrigin(name: string): string {
  return `code.profiles[${JSON.stringify(name)}].defaultAgentProfile`;
}

// `name` is undefined for the built-in defaults of a harness.
interface SelectedProfile {
  name?: string;
  profile: CodingProfile;
}

function selectProfile(
  settings: AssistantSettings,
  env: NodeJS.ProcessEnv,
  assistant: AssistantHarness,
  selection: ProfileSelection,
): SelectedProfile {
  const { explicit, explicitOrigin = "--profile", project, recorded } = selection;
  if (explicit !== undefined) return namedProfile(settings, explicit, explicitOrigin);
  if (project?.profile !== undefined)
    return namedProfile(settings, project.profile, "the project registry selection");
  if (typeof recorded === "string") return namedProfile(settings, recorded, "the recorded profile");
  if (recorded === null) return { profile: { harness: historicalHarness(assistant) } };
  return automaticProfile(settings, env, assistant);
}

// An assistant runs under its caller's own profile, not the agent profile it delegates to. The
// project registry selection applies to coding agents only.
function selectAssistantProfile(
  settings: AssistantSettings,
  env: NodeJS.ProcessEnv,
  assistant: AssistantHarness,
  selection: ProfileSelection,
): SelectedProfile {
  const { explicit, recorded } = selection;
  if (explicit !== undefined) return namedProfile(settings, explicit, "--profile");
  if (typeof recorded === "string") return namedProfile(settings, recorded, "the recorded profile");
  const harness = callerHarness(assistant);
  if (recorded === null) return { profile: { harness } };
  assertSectionValid(settings, "code.profiles");
  return codingAssistantProfile(settings, env, harness) ?? { profile: { harness } };
}

function callerHarness(assistant: AssistantHarness): CodingAgentId {
  const { harness } = assistant;
  if (isCodingAgentId(harness)) return harness;
  const reason =
    harness === undefined ? unrecognizedHarness(assistant) : `the caller's harness is ${harness}`;
  throw new Error(
    `Error: an AlignFirst Assistant runs under its caller's profile, but ${reason}: pass --profile.`,
  );
}

function checkAssistantHarness({ harness }: CodingProfile, name: string | undefined): void {
  const { assistantRefusal } = codingAgent(harness).launch;
  if (assistantRefusal === undefined) return;
  const label =
    name === undefined ? `the built-in ${harness} profile` : `profile ${JSON.stringify(name)}`;
  throw new Error(
    `Error: an AlignFirst Assistant cannot run under ${label}: ${assistantRefusal}. ` +
      `Select a ${listOf(ASSISTANT_RUNNER_IDS, "or")} profile with --profile.`,
  );
}

// A named reference never falls through to another profile, nor to an ignored one.
function namedProfile(settings: AssistantSettings, name: string, origin: string): SelectedProfile {
  assertSettingValid(settings, profileProperty(name));
  const profile = Object.hasOwn(settings.code.profiles ?? {}, name)
    ? settings.code.profiles?.[name]
    : undefined;
  const quoted = JSON.stringify(name);
  if (name.trim() === "" || profile === undefined) {
    throw referenceError(
      settings,
      origin,
      `${origin} names missing profile ${quoted}; define it in code.profiles or select another profile`,
    );
  }
  if (profile.disabled === true) {
    throw referenceError(
      settings,
      origin,
      `${origin} names disabled profile ${quoted}; enable it or select another profile`,
    );
  }
  if (isOpenclawProfile(profile)) {
    throw referenceError(
      settings,
      origin,
      `${origin} names ${profile.harness} profile ${quoted}, which launches no coding agent; ` +
        "select a coding-agent profile",
    );
  }
  return { name, profile };
}

// A command-line option, such as `--profile`, is wrong by itself; any other reference is wrong in
// a file.
function referenceError(settings: AssistantSettings, origin: string, detail: string): Error {
  return origin.startsWith("--")
    ? new Error(`Error: ${detail}`)
    : invalidConfig(settings.path, detail);
}

// A session recorded without a profile resumes on the built-ins of the assistant's harness.
function historicalHarness(assistant: AssistantHarness): CodingAgentId {
  const { harness } = assistant;
  if (isCodingAgentId(harness)) return harness;
  const reason =
    harness === undefined
      ? unrecognizedHarness(assistant)
      : `the assistant's harness is ${harness}`;
  throw new Error(
    "Error: a session without a recorded profile resumes with the built-ins of the assistant's " +
      `harness, but ${reason}: select --profile or a project registry profile.`,
  );
}

function unrecognizedHarness({ detected }: AssistantHarness): string {
  return detected.length > 1
    ? `the assistant's harness is not recognized (several coding agents detected: ${detected.join(", ")})`
    : "the assistant's harness is not recognized (no coding agent detected)";
}

function automaticProfile(
  settings: AssistantSettings,
  env: NodeJS.ProcessEnv,
  assistant: AssistantHarness,
): SelectedProfile {
  // An ignored profile could be the one to select: the launch must not reach another account.
  assertSectionValid(settings, "code.profiles");
  const { harness } = assistant;
  if (harness === undefined) return fallbackProfile(settings, assistant);
  if (!isCodingAgentId(harness)) {
    const own = enabledProfiles(settings).find(isOpenclawEntry);
    if (own === undefined) return fallbackProfile(settings, assistant);
    return namedProfile(settings, own.profile.defaultAgentProfile, defaultAgentOrigin(own.name));
  }
  const own = codingAssistantProfile(settings, env, harness);
  if (own === undefined) return { profile: { harness } };
  const target = own.profile.defaultAgentProfile;
  return target === undefined ? own : namedProfile(settings, target, defaultAgentOrigin(own.name));
}

function codingAssistantProfile(
  settings: AssistantSettings,
  env: NodeJS.ProcessEnv,
  harness: CodingAgentId,
): NamedProfile<CodingProfile> | undefined {
  const candidates = codingAssistantCandidates(settings, env, harness);
  if (candidates.length < 2) return candidates[0];
  throw invalidConfig(
    settings.path,
    `several profiles describe this ${harness} session: ${quotedNames(candidates)}; ` +
      "select --profile, a project registry profile, or set default: true on one of them",
  );
}

// The enabled profiles of the assistant's harness whose configDir matches the session's native
// directory. An exact match (null for an unset variable, a path for the same directory) wins;
// profiles with an omitted configDir match any session and apply only without an exact match.
// A harness without a directory variable has only such profiles. Among several, `default: true`
// wins.
function codingAssistantCandidates(
  settings: AssistantSettings,
  env: NodeJS.ProcessEnv,
  harness: CodingAgentId,
): NamedProfile<CodingProfile>[] {
  const own = enabledCodingProfiles(settings).filter(({ profile }) => profile.harness === harness);
  const variable = storageVariable(codingAgent(harness));
  const value = variable === undefined ? undefined : env[variable];
  const directory = value === "" ? undefined : value;
  const exact = own.filter(({ profile }) => matchesDirectory(profile.configDir, directory));
  const candidates =
    exact.length > 0 ? exact : own.filter(({ profile }) => profile.configDir === undefined);
  const preferred = candidates.filter(({ profile }) => profile.default === true);
  return preferred.length > 0 ? preferred : candidates;
}

function matchesDirectory(
  configDir: string | null | undefined,
  directory: string | undefined,
): boolean {
  if (configDir === undefined) return false;
  if (configDir === null) return directory === undefined;
  return directory !== undefined && resolve(configDir) === resolve(directory);
}

/** The name of the assistant's own profile; none when no profile, or several, describe the session. */
export function assistantProfileName(
  settings: AssistantSettings,
  harness: HarnessId | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  // An ignored profile could be the one that describes the session.
  if (harness === undefined || ignoredPartOf(settings, "code.profiles") !== undefined) return;
  const candidates = isCodingAgentId(harness)
    ? codingAssistantCandidates(settings, env, harness)
    : enabledProfiles(settings).filter(isOpenclawEntry);
  return candidates.length === 1 ? candidates[0].name : undefined;
}

// Reached without a coding agent as the assistant's harness.
function fallbackProfile(
  settings: AssistantSettings,
  assistant: AssistantHarness,
): SelectedProfile {
  const { harness } = assistant;
  const fallback = settings.code.fallbackProfile;
  if (fallback !== undefined) return namedProfile(settings, fallback, "code.fallbackProfile");
  assertSettingValid(settings, "code.fallbackProfile");
  const reason =
    harness === undefined
      ? unrecognizedHarness(assistant)
      : `the assistant's harness is ${harness}, without an enabled ${harness} profile`;
  throw new Error(`Error: no coding-agent profile applies: ${reason}. ${fallbackRemedy(settings)}`);
}

function fallbackRemedy(settings: AssistantSettings): string {
  const names = enabledCodingProfiles(settings).map(({ name }) => JSON.stringify(name));
  if (names.length === 1)
    return `Add "fallbackProfile": ${names[0]} under code in ${settings.path}, or pass --profile.`;
  if (names.length > 1)
    return `Set code.fallbackProfile in ${settings.path} to one of ${names.join(", ")}, or pass --profile.`;
  return (
    `Define a coding-agent profile under code.profiles in ${settings.path}, then set ` +
    "code.fallbackProfile or pass --profile."
  );
}

function checkDefaultModel(code: CodingProfile, path: string, profile: string | undefined): void {
  if (code.defaultModel === undefined) return;
  const models = resolveModels(code);
  if (models.includes(code.defaultModel)) return;
  const field = `code.profiles[${JSON.stringify(profile)}].defaultModel`;
  throw invalidConfig(
    path,
    models.length === 0
      ? `${field} is not accepted: ${NO_DECLARED_MODEL}, or remove defaultModel`
      : `${field} must be one of: ${models.join(", ")}`,
  );
}

function invalidConfig(path: string, detail: string): Error {
  return new Error(`Error: invalid settings ${path}: ${detail}`);
}
