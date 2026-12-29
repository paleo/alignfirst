import { type InvocationCommand, renderCommand } from "@alignfirst/docmap/invocation";

import { CliError } from "../cli-error.js";
import { renderCommandForm } from "../command-form.js";
import type { CommandContext } from "../context.js";
import { callerInvocation, COMMAND_SKILLS, skillsCommand } from "../skills.js";
import { readTemplate } from "../templates.js";

export const SETUP_TOPICS: readonly SetupTopic[] = [
  {
    name: "protocols",
    title: "Adopt the Protocols",
    description: "Adopt the AlignFirst protocols in a project.",
  },
  {
    name: "configuration",
    title: "Configuration File",
    description: "The `alignfirst.json` format and its sections.",
  },
  {
    name: "install",
    title: "Install the CLI",
    description: "Install, update or remove the AlignFirst CLI on the machine.",
  },
  {
    name: "skills",
    title: "Install the Skills",
    description: "Install, update or remove the global skills, or hand them to another tool.",
  },
  {
    name: "pin",
    title: "Pin the CLI Version",
    description: "Run a fixed CLI version, without automatic updates.",
  },
  {
    name: "work-files",
    title: "Work-Files Repository",
    description: "Share `.plans` through a separate team repository.",
  },
  {
    name: "companion",
    title: "Companion Directory",
    description: "Keep AlignFirst files outside the repository.",
  },
  {
    name: "docmap",
    title: "Docmap",
    description: "Adopt Docmap for the project's documentation.",
  },
  {
    name: "docmap-bootstrap",
    title: "Bootstrap Documentation",
    description: "Create or extend `docs/` by exploring the codebase.",
  },
  {
    name: "docmap-migrate-docs",
    title: "Migrate Existing Documents",
    description: "Bring an existing docs folder to Docmap conventions.",
  },
  {
    name: "docmap-rewrite-docs",
    title: "Rewrite Existing Documents",
    description: "Rewrite the documents that break the rules of the Docmap guide.",
  },
  {
    name: "docmap-migrate-skills",
    title: "Migrate Skills to Documentation",
    description: "Move project knowledge from agent skills into `docs/`.",
  },
  {
    name: "workspace",
    title: "Workspace Recipe",
    description: "Author the workspace and dev-server recipe.",
  },
  { name: "paseo", title: "Paseo", description: "Wire AlignFirst workspaces into Paseo." },
  {
    name: "assistant-project",
    title: "Prepare a Project for an Assistant",
    description: "The contract a project meets before an assistant works on it.",
  },
  {
    name: "coding-agent-assistant",
    title: "A Coding Agent as the Assistant",
    description:
      "Run Claude Code, Codex, Pi, Antigravity or Grok Build as the AlignFirst Assistant.",
  },
  {
    name: "settings",
    title: "Machine Settings",
    description:
      "The `{{ALIGNFIRST_HOME}}/settings.json` reference: the pin and updates, the assistant profiles, the projects root and the sync preferences.",
  },
  {
    name: "upgrade",
    title: "Upgrade AlignFirst",
    description: "Detect the installed layout and apply one-time migrations.",
  },
  {
    name: "upgrade-v1",
    title: "Upgrade from `_docs/` Instructions",
    description: "Migrate legacy `_docs/` instructions.",
  },
  {
    name: "upgrade-v2",
    title: "Upgrade from a Project Skill",
    description: "Migrate a standalone project skill.",
  },
  {
    name: "upgrade-v3",
    title: "Upgrade from Full-Content Skills",
    description: "Migrate full-content skills and `plans-share`.",
  },
  {
    name: "upgrade-workspaces",
    title: "Upgrade Multi-Stack Workspaces",
    description: "Clean break from workspace wrappers and `.alignfirst.json`.",
  },
  {
    name: "upgrade-data-dir",
    title: "Upgrade the Runtime Directory to `.data`",
    description: "Move a clone's `.local-wt` runtime directory to `.data`.",
  },
];
export const PROJECT_PATH_PLACEHOLDER = "{{PROJECT_PATH}}";
const RUNNER_CMD_PLACEHOLDER = "{{RUNNER_CMD}}";
const TOPICS_PLACEHOLDER = "{{TOPICS}}";
const SKILLS_PLACEHOLDER = "{{SKILLS}}";
const NPX_SKILLS_INSTALL_PLACEHOLDER = "{{NPX_SKILLS_INSTALL}}";
const SAMPLE_MANIFEST_PLACEHOLDER = "{{SAMPLE_MANIFEST}}";
const NPX_SKILLS_SOURCE = "https://github.com/paleo/alignfirst/tree/main/skills-variants/npx";
/** `--agent universal` keeps the canonical folder in `~/.agents/skills` for the other agents. */
const NPX_SKILLS_NON_INTERACTIVE = "--yes --agent universal --agent claude-code </dev/null";
const NPX_SKILLS_HINT = '# Delete the "--yes" line to choose the agents interactively.';
const OPTIONS_PER_LINE = 4;
// compat(aligndev): remove in v1
const TOPIC_ALIASES: Readonly<Record<string, string>> = { "aligndev-settings": "settings" };

export interface SetupTopic {
  name: string;
  title: string;
  /** May hold the placeholders of `renderCommandForm`. */
  description: string;
}

export function renderTopic(ctx: CommandContext, name: string): string {
  const target = Object.hasOwn(TOPIC_ALIASES, name) ? TOPIC_ALIASES[name] : name;
  const topic = SETUP_TOPICS.find((candidate) => candidate.name === target);
  if (topic === undefined)
    throw new CliError(`Unknown setup topic "${name}". Topics:\n${renderTopicList(ctx)}`);
  return renderSetupTemplate(ctx, `topics/${topic.name}.md`);
}

function renderTopicList(ctx: CommandContext): string {
  const list = SETUP_TOPICS.map(({ name, description }) => `- \`${name}\` — ${description}`);
  return renderCommandForm(list.join("\n"), ctx);
}

/** Renders every placeholder of the template contract except `{{PROJECT_PATH}}`. */
export function renderSetupTemplate(ctx: CommandContext, path: string): string {
  const template = renderCommandForm(readSetupTemplate(path), ctx);
  const invocation = callerInvocation(ctx);
  const skills = skillsCommand(invocation);
  return template
    .replaceAll(RUNNER_CMD_PLACEHOLDER, () => ctx.runnerForm)
    .replaceAll(TOPICS_PLACEHOLDER, () => renderTopicList(ctx))
    .replaceAll(SKILLS_PLACEHOLDER, () => skills.base)
    .replaceAll(NPX_SKILLS_INSTALL_PLACEHOLDER, () => renderNpxSkillsInstall(skills))
    .replaceAll(SAMPLE_MANIFEST_PLACEHOLDER, () => readSetupTemplate("examples/alignfirst.json"));
}

function readSetupTemplate(path: string): string {
  return readTemplate(`setup/${path}`).trimEnd();
}

/**
 * Installs the command skills in the `npx` variant, through `npx skills`. The non-interactive
 * options stand on their own line: deleting it leaves the command of the interactive dialog.
 */
function renderNpxSkillsInstall(launcher: InvocationCommand): string {
  const options = ["--global", ...COMMAND_SKILLS.map((name) => `--skill ${name}`)];
  const lines = [renderCommand(launcher, ["add", NPX_SKILLS_SOURCE]), NPX_SKILLS_NON_INTERACTIVE];
  for (let i = 0; i < options.length; i += OPTIONS_PER_LINE)
    lines.push(options.slice(i, i + OPTIONS_PER_LINE).join(" "));
  return `${NPX_SKILLS_HINT}\n${lines.join(" \\\n  ")}`;
}
