import type { ModelDeclarations } from "../harness/harness.js";
import { LATEST } from "../harness/model-families.js";
import { type CodingAgentId, codingAgent } from "../harness/registry.js";

export const NO_DECLARED_MODEL =
  "the profile declares no model. Declare modelFamilies, modelAliases or models in the profile";

// What the model functions read from a profile.
export interface ModelSettings extends ModelDeclarations {
  harness: CodingAgentId;
}

// The accepted model names of a profile, biggest model first: its nonempty `models` as written,
// else its built-in aliases, then its other alias names.
export function resolveModels(profile: ModelSettings): readonly string[] {
  if (profile.models !== undefined && profile.models.length > 0) return profile.models;
  return [
    ...new Set([...builtInAliases(profile).keys(), ...Object.keys(profile.modelAliases ?? {})]),
  ];
}

export function expandBuiltInAlias(
  profile: ModelSettings,
  model: string | undefined,
): string | undefined {
  if (model === undefined) return;
  return builtInAliases(profile).get(model) ?? model;
}

function builtInAliases(profile: ModelSettings): ReadonlyMap<string, string> {
  return codingAgent(profile.harness).models.builtInAliases(profile);
}

// The remedy for a selector that the catalog of its harness resolves.
export function modelPatternRemedy(
  agent: CodingAgentId,
  selector: string | undefined,
): string | undefined {
  if (selector === undefined || !selector.includes(LATEST)) return;
  return codingAgent(agent).models.patternRemedy;
}

export function expandModelAlias(
  model: string | undefined,
  aliases: Readonly<Record<string, string>> = {},
): string | undefined {
  return model !== undefined && Object.hasOwn(aliases, model) ? aliases[model] : model;
}
