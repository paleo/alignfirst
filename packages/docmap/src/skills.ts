import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type Invocation, type InvocationCommand, packageCommand } from "./invocation.js";

export const SKILL_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"] as const;
export const SKILLS_UPDATE_ARGS: readonly string[] = [
  "update",
  "--global",
  "--yes",
  "--source",
  "paleo/alignfirst",
];

export interface SkillRootsContext {
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface InstalledSkill {
  root: string;
  version: string | undefined;
  /** `metadata.cli-version`: the CLI version a pinned skill launches. */
  cliVersion: string | undefined;
}

/** The global skill roots in precedence order, deduplicated by canonical path. */
export function resolveSkillRoots(ctx: SkillRootsContext): string[] {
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

function resolvePiAgentDir({ home, cwd, env }: SkillRootsContext): string {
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
    const metadata = readSkillMetadata(skillFile);
    return {
      root,
      version: readMetadataField(metadata, "version"),
      cliVersion: readMetadataField(metadata, "cli-version"),
    };
  }
  return;
}

/** The indented block under `metadata:` in the frontmatter, read line by line. */
function readSkillMetadata(path: string): string | undefined {
  const content = readFileSync(path, "utf-8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  if (frontmatter === undefined) return;
  return /^metadata:\s*\r?\n((?:^[ \t]+.*(?:\r?\n|$))*)/m.exec(frontmatter)?.[1];
}

function readMetadataField(metadata: string | undefined, key: string): string | undefined {
  if (metadata === undefined) return;
  const pattern = new RegExp(`^[ \\t]+${key}:[ \\t]*"?([^"\\r\\n]+)"?[ \\t]*$`, "m");
  return pattern.exec(metadata)?.[1]?.trim();
}

/** The `skills` package launcher, through the package runner of the invocation. */
export function skillsCommand(invocation: Invocation): InvocationCommand {
  return packageCommand(invocation, { packageName: "skills", binaryName: "skills" }, "skills");
}
