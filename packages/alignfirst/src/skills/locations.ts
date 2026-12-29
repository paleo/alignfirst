import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import type { AlignfirstHome } from "../alignfirst-home.js";
import type { Profile } from "../code/code-settings.js";
import { CONFIG_DIRECTORY_VARIABLES } from "../code/harness-environment.js";
import type { CommandContext } from "../context.js";
import { accountHomes } from "../install/account-homes.js";
import { loadAssistantSettings } from "../settings.js";

const CLAUDE_VARIABLE = CONFIG_DIRECTORY_VARIABLES.claude;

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
 * environment, then the directory of each `claude` profile, disabled or not, of every AlignFirst home
 * of the account.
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
  const profiles = accountHomes(ctx).flatMap((alignfirstHome) =>
    Object.entries(profilesOf(ctx, alignfirstHome)),
  );
  for (const [name, profile] of profiles) {
    if (profile.harness !== "claude") continue;
    const path =
      typeof profile.configDir === "string" ? profile.configDir : absoluteVariable(profile.env);
    if (path !== undefined) candidates.push({ path, source: `profile ${name}` });
  }
  return candidates;
}

function profilesOf(ctx: CommandContext, alignfirstHome: AlignfirstHome): Record<string, Profile> {
  // The context caches the settings of its own AlignFirst home only.
  const { home, form } = ctx;
  const source = alignfirstHome === ctx.alignfirstHome ? ctx : { home, form, alignfirstHome };
  return loadAssistantSettings(source).settings.code.profiles ?? {};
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
