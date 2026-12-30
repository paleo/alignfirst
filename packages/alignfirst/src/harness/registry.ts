import { agy } from "./agy/agy.js";
import { claude } from "./claude/claude.js";
import { codex } from "./codex/codex.js";
import { grok } from "./grok/grok.js";
import type { CodingAgentHarness, EnvironmentMarker, Harness } from "./harness.js";
import { openclaw } from "./openclaw/openclaw.js";
import { pi } from "./pi/pi.js";

export const CODING_AGENTS = [claude, codex, pi, agy, grok] as const;
export const HARNESSES = [...CODING_AGENTS, openclaw] as const;

export const CODING_AGENT_IDS: readonly CodingAgentId[] = CODING_AGENTS.map(({ id }) => id);
export const HARNESS_IDS: readonly HarnessId[] = HARNESSES.map(({ id }) => id);
/** The coding agents whose native quota the CLI reads. */
export const QUOTA_SOURCE_IDS: readonly QuotaSource[] = CODING_AGENT_IDS.filter(isQuotaSource);
/** The coding agents that run a non-interactive assistant. */
export const ASSISTANT_RUNNER_IDS: readonly CodingAgentId[] = CODING_AGENT_IDS.filter(
  (id) => codingAgent(id).launch.assistantRefusal === undefined,
);

export type CodingAgentId = (typeof CODING_AGENTS)[number]["id"];
export type HarnessId = (typeof HARNESSES)[number]["id"];

export type DescriptionOf<K extends CodingAgentId> = Extract<
  (typeof CODING_AGENTS)[number],
  { id: K }
>;

export type QuotaSource = {
  [K in CodingAgentId]: DescriptionOf<K>["quota"] extends true ? K : never;
}[CodingAgentId];

/** A coding agent whose model catalog resolves the `{latest}` patterns. */
export type CatalogAgentId = {
  [K in CodingAgentId]: DescriptionOf<K>["models"] extends { patternRemedy: string } ? K : never;
}[CodingAgentId];

export function codingAgent(id: CodingAgentId): CodingAgentHarness {
  return findById(CODING_AGENTS, id);
}

export function harness(id: HarnessId): Harness {
  return findById(HARNESSES, id);
}

function findById<H extends Harness>(harnesses: readonly H[], id: string): H {
  const found = harnesses.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`Error: unknown harness "${id}".`);
  return found;
}

export function isCodingAgentId(value: unknown): value is CodingAgentId {
  return CODING_AGENT_IDS.some((id) => id === value);
}

export function isHarnessId(value: unknown): value is HarnessId {
  return HARNESS_IDS.some((id) => id === value);
}

export function isQuotaSource(id: CodingAgentId): id is QuotaSource {
  return codingAgent(id).quota;
}

export function isCatalogAgentId(id: CodingAgentId): id is CatalogAgentId {
  return codingAgent(id).models.patternRemedy !== undefined;
}

/** The coding agents whose session runs this process; one gives the assistant's harness. */
export function detectCodingAgents(env: NodeJS.ProcessEnv): CodingAgentId[] {
  return CODING_AGENTS.filter((agent) => hasMarker(agent, env)).map(({ id }) => id);
}

/** The environment holds a marker of the harness. */
export function hasMarker({ markers }: Harness, env: NodeJS.ProcessEnv): boolean {
  return markers.some((marker) => markerMatches(marker, env));
}

function markerMatches({ name, value }: EnvironmentMarker, env: NodeJS.ProcessEnv): boolean {
  const actual = env[name];
  if (actual === undefined || actual === "") return false;
  return value === undefined || actual === value;
}
