import { resolveEfforts } from "../../code/efforts.js";
import { resolveModels } from "../../code/models.js";
import type { NamedProfile } from "../../code/code-config.js";
import type { CodingProfile } from "../../code/code-settings.js";
import type { CommandFormContext } from "../../command-form.js";
import type { CodingAgentId } from "../../harness/registry.js";
import { escapeControlCharacters } from "../../project/format.js";
import { type ActiveBlocks, renderGuideTemplate } from "./render-template.js";

export interface CodeGuideOptions {
  active: ActiveBlocks;
  ctx: CommandFormContext;
  harness: CodingAgentId;
  models: readonly string[];
  defaultModel?: string;
  efforts: readonly string[];
  defaultEffort?: string;
  // The selected profile's name; null for built-in defaults.
  profile?: string | null;
  // The enabled coding-agent profiles of the settings.
  profiles?: NamedProfile<CodingProfile>[];
}

export function renderCodeGuide(options: CodeGuideOptions): string {
  const {
    active,
    ctx,
    harness,
    models,
    defaultModel,
    efforts,
    defaultEffort,
    profile = null,
  } = options;
  return renderGuideTemplate("code.md", active, ctx, {
    AGENT: harness,
    PROFILE: profile ?? "(built-in)",
    PROFILES: renderProfiles(options.profiles ?? [], profile),
    PERMISSIONS: permissions(harness),
    MODEL_POLICY: modelPolicy(models),
    DEFAULT_MODEL:
      defaultModel === undefined ? "the coding agent's default" : `\`${defaultModel}\``,
    EFFORT_POLICY: `One of ${efforts.map((level) => `\`${level}\``).join(", ")}`,
    DEFAULT_EFFORT:
      defaultEffort === undefined ? "the coding agent's default" : `\`${defaultEffort}\``,
  });
}

function permissions(harness: CodingAgentId): string {
  switch (harness) {
    case "claude":
      return "Normal runs use `--permission-mode auto`, plus `--add-dir <companion>` for a project with a companion directory. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-skip-permissions`";
    case "codex":
      return "Normal runs use `--sandbox workspace-write`, plus `--add-dir <companion>` for a project with a companion directory. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-bypass-approvals-and-sandbox`";
    case "pi":
      return "Pi uses ordinary OS permissions, including companion access. `profile.skipPermissions` has no effect. Saved project trust is honored; no forced approval is passed";
    case "agy":
      return "Normal runs use Antigravity's auto mode with its terminal sandbox, plus `--add-dir <companion>` for a project with a companion directory and `--add-dir <git common directory>` in a linked worktree. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-skip-permissions`";
    case "grok":
      return "Normal runs use `--permission-mode auto`. New sessions in that mode add the companion with `--add-dir`; resumes keep their folders. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--always-approve`. Saved folder trust is honored";
  }
}

function modelPolicy(models: readonly string[]): string {
  if (models.length === 0) return "Not accepted: the profile declares no model";
  const names = models.map((model) => `\`${model}\``).join(", ");
  return models.length === 1 ? `Only ${names}` : `One of ${names}, biggest first`;
}

// Trusts the settings: no executable, login or environment value is consulted.
function renderProfiles(profiles: NamedProfile<CodingProfile>[], selected: string | null): string {
  if (profiles.length === 0) {
    return "No named profile is configured: the agent runs with the built-in defaults of its harness.";
  }
  const rows = profiles.map(({ name, profile }) =>
    [
      cell(name),
      profile.harness,
      name === selected ? "yes" : "no",
      renderModels(resolveModels(profile)),
      profile.defaultModel === undefined ? "native default" : cell(profile.defaultModel),
      resolveEfforts(profile.harness, profile.efforts).map(cell).join(", "),
      profile.defaultEffort === undefined ? "native default" : cell(profile.defaultEffort),
    ].join(" | "),
  );
  return [
    "| Profile | Harness | Selected | Models, biggest first | Default model | Efforts | Default effort |",
    "|---------|---------|----------|-----------------------|---------------|---------|----------------|",
    ...rows.map((row) => `| ${row} |`),
    "",
    "Pass `--profile <name>` for another agent or account; omit it to keep the selected profile.",
  ].join("\n");
}

function renderModels(models: readonly string[]): string {
  return models.length === 0 ? "none" : models.map(cell).join(", ");
}

function cell(value: string): string {
  return `\`${escapeControlCharacters(value).replaceAll("|", "\\|")}\``;
}
