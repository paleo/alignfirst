import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import type { Profile } from "../code/code-settings.js";
import type { CommandContext } from "../context.js";
import { storageVariable } from "../harness/harness.js";
import { CODING_AGENT_IDS, type CodingAgentId, codingAgent } from "../harness/registry.js";
import { loadAssistantSettings } from "../settings.js";

/** A native directory of a harness that reads the skills through links. */
export interface LinkedNativeDirectory {
  path: string;
  /** What names the directory: `default`, `CLAUDE_CONFIG_DIR`, `profile <name>`. */
  sources: string[];
}

/** `~/.agents/skills`: the canonical folders for Codex, Pi, Antigravity and Grok Build. */
export function canonicalSkillsRoot(home: string): string {
  return join(home, ".agents", "skills");
}

export function canonicalSkillDir(home: string, name: string): string {
  return join(canonicalSkillsRoot(home), name);
}

/** Its canonical folder holds a `SKILL.md`. */
export function isSkillInstalled(home: string, name: string): boolean {
  return existsSync(join(canonicalSkillDir(home, name), "SKILL.md"));
}

/** Where `npx skills` links the skills for Gemini. */
export function geminiSkillsDir(home: string): string {
  return join(home, ".gemini", "config", "skills");
}

/**
 * The existing native directories of the harnesses with linked skills, once per real path. For each
 * harness: its default directory, the one of the environment, such as `CLAUDE_CONFIG_DIR`, then the
 * directory of each of its profiles, disabled or not.
 */
export function resolveLinkedNativeDirectories(ctx: CommandContext): LinkedNativeDirectory[] {
  const byRealPath = new Map<string, LinkedNativeDirectory>();
  for (const { path, source } of listCandidates(ctx)) {
    const realPath = existingDirectory(path);
    if (realPath === undefined) continue;
    const known = byRealPath.get(realPath);
    if (known === undefined) byRealPath.set(realPath, { path, sources: [source] });
    else if (!known.sources.includes(source)) known.sources.push(source);
  }
  return [...byRealPath.values()];
}

interface Candidate {
  path: string;
  source: string;
}

function listCandidates(ctx: CommandContext): Candidate[] {
  const profiles = loadAssistantSettings(ctx).settings.code.profiles ?? {};
  return CODING_AGENT_IDS.flatMap((id) => {
    const { skills } = codingAgent(id);
    if (skills?.linked !== true) return [];
    return harnessCandidates(ctx, id, dirname(skills.root(ctx)), profiles);
  });
}

function harnessCandidates(
  ctx: CommandContext,
  id: CodingAgentId,
  defaultDirectory: string,
  profiles: Readonly<Record<string, Profile>>,
): Candidate[] {
  const candidates: Candidate[] = [{ path: defaultDirectory, source: "default" }];
  const variable = storageVariable(codingAgent(id));
  if (variable === undefined) return candidates;
  const fromEnvironment = absoluteVariable(ctx.env, variable);
  if (fromEnvironment !== undefined) candidates.push({ path: fromEnvironment, source: variable });
  for (const [name, profile] of Object.entries(profiles)) {
    if (profile.harness !== id) continue;
    const path =
      typeof profile.configDir === "string"
        ? profile.configDir
        : absoluteVariable(profile.env, variable);
    if (path !== undefined) candidates.push({ path, source: `profile ${name}` });
  }
  return candidates;
}

/** The variable of an environment, when it is an absolute path. */
function absoluteVariable(
  env: Record<string, string | undefined> | undefined,
  variable: string,
): string | undefined {
  const value = env?.[variable];
  return value !== undefined && isAbsolute(value) ? value : undefined;
}

/** The real path of an existing directory. */
function existingDirectory(path: string): string | undefined {
  try {
    return statSync(path).isDirectory() ? realpathSync(path) : undefined;
  } catch {
    return;
  }
}
