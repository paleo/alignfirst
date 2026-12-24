import {
  type Invocation,
  type InvocationCommand,
  packageCommand,
  readLaunchEvidence,
  resolveInvocation,
} from "@alignfirst/docmap/invocation";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { CommandContext } from "./context.js";

export const ASSISTANT_SKILL = "alassistant";

/** Only a human invokes them: their sources carry `disable-model-invocation: true`. */
export const COMMAND_SKILLS: readonly string[] = [
  "alspec",
  "alplan",
  "al",
  "alcatchup",
  "alcatchupaad",
  "alcatchupspec",
  "almerge",
  "alreview",
  "aldescription",
  ASSISTANT_SKILL,
];
/** Installed only when named; once installed, updated like the others. */
export const OPTIONAL_SKILLS: readonly string[] = ["alignfirst", "paseo-alignfirst-workspace"];
/** Installed by AlignFirst; `alignfirst-openclaw-setup` stays outside. */
export const MANAGED_SKILLS: readonly string[] = [...COMMAND_SKILLS, ...OPTIONAL_SKILLS];
/** No longer shipped: a write of the skills removes an installed one. */
export const RETIRED_SKILLS: readonly string[] = ["aldispatcher"];

export const SKILLS_SOURCE = "paleo/alignfirst";
export const SKILLS_UPDATE_ARGS: readonly string[] = [
  "update",
  "--global",
  "--yes",
  "--source",
  SKILLS_SOURCE,
];

const SKILL_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"] as const;
const PACKAGE_RUNNER_PATTERN = /\b(?:npx|bunx|pnpm dlx|yarn dlx)\b/;

export interface InstalledSkill {
  root: string;
  version: string | undefined;
  /** The `SKILL.md` names no package runner: it calls the installed CLI. */
  runnerFree: boolean;
}

/**
 * The command skills an installation lacks. They are installed together, and `alassistant` alone
 * is a complete setup. Without any command skill, none is missing: the callers say so apart.
 */
export function missingCommandSkills(installed: readonly string[]): string[] {
  const commands = COMMAND_SKILLS.filter((name) => installed.includes(name));
  if (commands.every((name) => name === ASSISTANT_SKILL)) return [];
  return COMMAND_SKILLS.filter((name) => !installed.includes(name));
}

export function resolveSkillRoots(ctx: CommandContext): string[] {
  const roots = [
    ...SKILL_ROOTS.map((root) => join(ctx.home, root)),
    join(resolvePiAgentDir(ctx), "skills"),
  ];
  const seen = new Set<string>();
  return roots.filter((root) => {
    const canonical = existsSync(root) ? realpathSync(root) : resolve(root);
    if (seen.has(canonical)) return false;
    seen.add(canonical);
    return true;
  });
}

function resolvePiAgentDir({ home, cwd, env }: CommandContext): string {
  const value = env.PI_CODING_AGENT_DIR;
  if (value === undefined || value === "") return join(home, ".pi", "agent");
  if (value === "~") return home;
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\")))
    return join(home, value.slice(2));
  if (/^file:\/\//.test(value)) return fileURLToPath(value);
  return resolve(cwd, value);
}

export function findInstalledSkill(
  roots: readonly string[],
  name: string,
): InstalledSkill | undefined {
  for (const root of roots) {
    const skillFile = join(root, name, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const content = readFileSync(skillFile, "utf-8");
    return {
      root,
      version: readSkillVersion(content),
      runnerFree: !PACKAGE_RUNNER_PATTERN.test(content),
    };
  }
  return;
}

export function readSkillVersion(content: string): string | undefined {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  if (frontmatter === undefined) return;
  const metadata = /^metadata:\s*\r?\n((?:^[ \t]+.*(?:\r?\n|$))*)/m.exec(frontmatter)?.[1];
  if (metadata === undefined) return;
  return /^\s+version:\s*"?([^"\r\n]+)"?\s*$/m.exec(metadata)?.[1]?.trim();
}

/** How this CLI was launched: the context's invocation, or one resolved from the process. */
export function callerInvocation(ctx: CommandContext): Invocation {
  return (
    ctx.invocation ??
    resolveInvocation(
      { packageName: "alignfirst", binaryName: "alignfirst" },
      { ...readLaunchEvidence(), env: ctx.env, cwd: ctx.cwd },
    )
  );
}

/** The `skills` package launcher, through the package runner of the invocation. */
export function skillsCommand(invocation: Invocation): InvocationCommand {
  return packageCommand(invocation, { packageName: "skills", binaryName: "skills" }, "skills");
}
