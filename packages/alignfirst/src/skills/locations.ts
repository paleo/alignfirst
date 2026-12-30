import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import type { CommandContext } from "../context.js";
import { storageVariable } from "../harness/harness.js";
import { codingAgent } from "../harness/registry.js";
import { loadAssistantSettings } from "../settings.js";

const CLAUDE_VARIABLE = storageVariable(codingAgent("claude"));

/** A Claude configuration directory, which reads the skills through links. */
export interface ClaudeDirectory {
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
 * The existing Claude directories, once per real path: `~/.claude`, `CLAUDE_CONFIG_DIR` of the
 * environment, then the directory of each `claude` profile, disabled or not.
 */
export function resolveClaudeDirectories(ctx: CommandContext): ClaudeDirectory[] {
  const byRealPath = new Map<string, ClaudeDirectory>();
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
  const candidates: Candidate[] = [{ path: join(ctx.home, ".claude"), source: "default" }];
  const fromEnvironment = absoluteVariable(ctx.env);
  if (fromEnvironment !== undefined && CLAUDE_VARIABLE !== undefined)
    candidates.push({ path: fromEnvironment, source: CLAUDE_VARIABLE });
  const profiles = loadAssistantSettings(ctx).settings.code.profiles ?? {};
  for (const [name, profile] of Object.entries(profiles)) {
    if (profile.harness !== "claude") continue;
    const path =
      typeof profile.configDir === "string" ? profile.configDir : absoluteVariable(profile.env);
    if (path !== undefined) candidates.push({ path, source: `profile ${name}` });
  }
  return candidates;
}

/** `CLAUDE_CONFIG_DIR` of an environment, when it is an absolute path. */
function absoluteVariable(env: Record<string, string | undefined> | undefined): string | undefined {
  if (CLAUDE_VARIABLE === undefined) return;
  const value = env?.[CLAUDE_VARIABLE];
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
