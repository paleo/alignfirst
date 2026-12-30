import { alignfirstHomeLabel } from "../alignfirst-home.js";
import type { CommandFormContext } from "../command-form.js";
import { listOf } from "../format.js";
import { LATEST, MODEL_FAMILY_NAMES } from "../harness/model-families.js";
import {
  CODING_AGENT_IDS,
  type CodingAgentId,
  codingAgent,
  HARNESS_IDS,
  isHarnessId,
  QUOTA_SOURCE_IDS,
  type QuotaSource,
} from "../harness/registry.js";
import {
  arrayOf,
  boolean,
  type Check,
  isPlainObject,
  literal,
  matching,
  nonblankString,
  nulFreeString,
  object,
  optional,
  record,
  rejectField,
} from "../json-shape.js";
import { resolveEfforts } from "./efforts.js";

/** The keys of the `code` section. */
export const CODE_SETTING_KEYS = ["fallbackProfile", "profiles"];
/** The warning path of any profile: the profile names are redacted. */
export const PROFILE_WARNING_PATH = "code.profiles[<entry>]";

const environmentName = matching(/^[A-Za-z_][A-Za-z0-9_]*$/);
const environmentShape = record(nulFreeString, environmentName);
const RETIRED_CODE_KEYS = ["agent", "defaultModel", "models", "skipPermissions", "unset"];
// Recognized keys of a coding-agent profile that an openclaw profile rejects.
const CODING_ONLY_PROFILE_KEYS = [
  "default",
  "configDir",
  "defaultModel",
  "models",
  "modelAliases",
  "modelFamilies",
  "defaultEffort",
  "efforts",
  "skipPermissions",
  "env",
  "unset",
  "quota",
];

export interface CodeSettings {
  fallbackProfile?: string;
  profiles?: Record<string, Profile>;
}

export type Profile = CodingProfile | OpenclawProfile;

export interface CodingProfile {
  harness: CodingAgentId;
  defaultAgentProfile?: string;
  disabled?: boolean;
  default?: boolean;
  configDir?: string | null;
  defaultModel?: string;
  models?: string[];
  modelAliases?: Record<string, string>;
  // Maps a model family to the text placed before its model names.
  modelFamilies?: Record<string, string>;
  defaultEffort?: string;
  efforts?: string[];
  skipPermissions?: boolean;
  env?: Record<string, string>;
  unset?: string[];
  quota?: QuotaSettings;
}

// Describes an OpenClaw assistant; it launches nothing.
export interface OpenclawProfile {
  harness: "openclaw";
  defaultAgentProfile: string;
  disabled?: boolean;
}

export interface QuotaSettings {
  source: QuotaSource | "none";
  configDir?: string | null;
  env?: Record<string, string>;
  unset?: string[];
}

/** Reports an unknown key of the object at `path`. */
export type UnknownSettingHandler = (path: string, key: string) => void;

/**
 * The shape of one profile, dispatched on `harness`: an openclaw profile accepts only its own
 * keys. `label` names the settings file in the deprecation warning of the legacy key `agent`.
 */
export function profileShape(warn: UnknownSettingHandler, label: string): Check<Profile> {
  const quotaShape = object<QuotaSettings>(
    {
      source: literal(...QUOTA_SOURCE_IDS, "none"),
      configDir: optional(directoryValue),
      env: optional(environmentShape),
      unset: optional(arrayOf(environmentName)),
    },
    warn,
  );
  const codingShape = object<CodingProfile>(
    {
      harness: literal(...CODING_AGENT_IDS),
      defaultAgentProfile: optional(nonblankString),
      disabled: optional(boolean),
      default: optional(boolean),
      configDir: optional(directoryValue),
      defaultModel: optional(nonblankString),
      models: optional(arrayOf(nonblankString)),
      modelAliases: optional(record(nonblankString, nonblankString)),
      modelFamilies: optional(record(nonblankString, nonblankString)),
      defaultEffort: optional(nonblankString),
      efforts: optional(arrayOf(nonblankString)),
      skipPermissions: optional(boolean),
      env: optional(environmentShape),
      unset: optional(arrayOf(environmentName)),
      quota: optional(quotaShape),
    },
    warn,
  );
  const openclawShape = object<OpenclawProfile>(
    {
      harness: literal("openclaw"),
      defaultAgentProfile: nonblankString,
      disabled: optional(boolean),
    },
    warn,
  );
  return (raw, path, warningPath = path) => {
    if (!isPlainObject(raw)) return codingShape(raw, path, warningPath);
    const legacy = !Object.hasOwn(raw, "harness") && Object.hasOwn(raw, "agent");
    const value = legacy ? mapLegacyAgent(raw, warningPath, label) : raw;
    const harness = "harness" in value ? value.harness : undefined;
    if (harness === "openclaw") {
      for (const key of CODING_ONLY_PROFILE_KEYS) {
        if (Object.hasOwn(value, key))
          rejectField(
            path,
            key,
            "be removed: an openclaw profile accepts only harness, defaultAgentProfile and disabled",
          );
      }
      return openclawShape(value, path, warningPath);
    }
    if (!isHarnessId(harness)) {
      rejectField(path, legacy ? "agent" : "harness", `be one of ${HARNESS_IDS.join(", ")}`);
    }
    return codingShape(value, path, warningPath);
  };
}

// One-off exception to the retired-keys policy: the pre-`harness` key still reads, in memory only.
function mapLegacyAgent(
  profile: Record<string, unknown>,
  warningPath: string,
  label: string,
): Record<string, unknown> {
  console.warn(
    `Warning: deprecated ${label} setting ${warningPath}.agent: read as "harness". ` +
      'Rename "agent" to "harness".',
  );
  const { agent, ...rest } = profile;
  return { ...rest, harness: agent };
}

function directoryValue(value: unknown, path: string): string | null {
  if (value === null) return null;
  nonblankString(value, path);
  return nulFreeString(value, path);
}

/** The migration hint of a retired key of the `code` section, or undefined. */
export function retiredCodeSettingHint(
  path: string,
  key: string,
  { form, alignfirstHome }: CommandFormContext,
): string | undefined {
  if (path === "code" && key === "profile")
    return (
      "code.profile is retired: set defaultAgentProfile on the assistant's profile, " +
      "or code.fallbackProfile. Remove it."
    );
  if (path === "code" && key === "quotaCheck")
    return (
      "code.quotaCheck is retired: set the root key awareness of " +
      `${alignfirstHomeLabel(alignfirstHome)}/settings.json. Remove it.`
    );
  if (path === PROFILE_WARNING_PATH && key === "agent")
    return 'The profile key "agent" was renamed to "harness". Remove it.';
  if (path === "code" && key === "defaultProfiles")
    return (
      "code.defaultProfiles is retired: manually move each needed preference to its referenced " +
      "matching-agent profile's default: true (omit singleton flags), remove the map and " +
      'keep profile names unchanged. See "Convert AlignDev Profile Defaults" in ' +
      `\`${form} setup guide upgrade\`.`
    );
  if (path === "code" && RETIRED_CODE_KEYS.includes(key))
    return (
      "Retired launch setting: move it into a profile under code.profiles, then select that " +
      "profile with the assistant profile's defaultAgentProfile or code.fallbackProfile " +
      "(manual conversion required)."
    );
  return;
}

/**
 * The first problem of a coding profile that its shape does not express, or undefined. `field`
 * names the profile in the problem.
 */
export function codingProfileProblem(profile: CodingProfile, field: string): string | undefined {
  return (
    environmentProblem(profile, profile.harness, field) ??
    modelFamiliesProblem(profile, field) ??
    modelPatternsProblem(profile, field) ??
    defaultEffortProblem(profile, field) ??
    quotaProblem(profile.quota, field)
  );
}

function environmentProblem(
  settings: CodingProfile | QuotaSettings,
  agent: CodingAgentId,
  field: string,
): string | undefined {
  const overlap = settings.unset?.find((name) => Object.hasOwn(settings.env ?? {}, name));
  if (overlap !== undefined) return `${field}.unset overlaps ${field}.env for ${overlap}`;
  if (settings.configDir === undefined) return;
  const { nativeStorage } = codingAgent(agent);
  if ("reason" in nativeStorage)
    return `${field}.configDir is not supported for ${agent}: ${nativeStorage.reason}; remove it`;
  const { variable } = nativeStorage;
  if (Object.hasOwn(settings.env ?? {}, variable) || settings.unset?.includes(variable))
    return `${field}.configDir conflicts with env/unset for ${variable}`;
  return;
}

function modelFamiliesProblem(profile: CodingProfile, field: string): string | undefined {
  if (profile.modelFamilies === undefined) return;
  if (codingAgent(profile.harness).models.families !== true) {
    const accepting = CODING_AGENT_IDS.filter((id) => codingAgent(id).models.families === true);
    return `${field}.modelFamilies is valid only in a ${listOf(accepting, "or")} profile; remove it`;
  }
  for (const [family, prefix] of Object.entries(profile.modelFamilies)) {
    const entry = `${field}.modelFamilies[${JSON.stringify(family)}]`;
    if (!MODEL_FAMILY_NAMES.includes(family))
      return `${entry} is not a known family; use one of ${MODEL_FAMILY_NAMES.join(", ")}`;
    if (prefix.includes(LATEST)) return `${entry} must not contain ${LATEST}: the family adds it`;
  }
  return;
}

// A model value holding `{latest}` is a pattern, which a harness without a catalog cannot match.
function modelPatternsProblem(profile: CodingProfile, field: string): string | undefined {
  const { name: harnessName, models } = codingAgent(profile.harness);
  for (const { name, value } of modelValues(profile, field)) {
    const count = value.split(LATEST).length - 1;
    if (count > 0 && models.patternRemedy === undefined)
      return `${name} must not contain ${LATEST}: ${harnessName} resolves its model names itself`;
    if (count > 1) return `${name} must contain ${LATEST} at most once`;
  }
  return;
}

interface ModelValue {
  name: string;
  value: string;
}

function modelValues(profile: CodingProfile, field: string): ModelValue[] {
  const values = Object.entries(profile.modelAliases ?? {}).map(([alias, value]) => ({
    name: `${field}.modelAliases[${JSON.stringify(alias)}]`,
    value,
  }));
  (profile.models ?? []).forEach((value, index) => {
    values.push({ name: `${field}.models[${index}]`, value });
  });
  if (profile.defaultModel !== undefined) {
    values.push({ name: `${field}.defaultModel`, value: profile.defaultModel });
  }
  return values;
}

function defaultEffortProblem(profile: CodingProfile, field: string): string | undefined {
  if (profile.defaultEffort === undefined) return;
  const efforts = resolveEfforts(profile.harness, profile.efforts);
  if (efforts.includes(profile.defaultEffort)) return;
  return `${field}.defaultEffort must be one of: ${efforts.join(", ")}`;
}

function quotaProblem(quota: QuotaSettings | undefined, field: string): string | undefined {
  if (quota === undefined) return;
  if (quota.source !== "none") return environmentProblem(quota, quota.source, `${field}.quota`);
  if (Object.keys(quota).some((key) => key !== "source"))
    return `${field}.quota with source none accepts no other options`;
  return;
}

/** Resolves the `configDir` strings of a profile and of its quota source in place. */
export function resolveProfileDirectories(
  profile: CodingProfile,
  resolvePath: (written: string) => string,
): void {
  if (typeof profile.configDir === "string") profile.configDir = resolvePath(profile.configDir);
  if (typeof profile.quota?.configDir === "string")
    profile.quota.configDir = resolvePath(profile.quota.configDir);
}
