import type { CodingAgentHarness } from "../harness.js";
import { familyAliases } from "../model-families.js";

export const agy = {
  id: "agy",
  name: "Antigravity",
  platform: "codingAgent",
  markers: [{ name: "ANTIGRAVITY_AGENT", value: "1" }],
  executable: "agy",
  session: {
    idVariable: "ANTIGRAVITY_CONVERSATION_ID",
    variables: [
      "ANTIGRAVITY_AGENTAPI_EXE",
      "ANTIGRAVITY_APP_DATA_DIR",
      "ANTIGRAVITY_CSRF_TOKEN",
      "ANTIGRAVITY_LS_ADDRESS",
      "ANTIGRAVITY_LS_VERSION",
      "ANTIGRAVITY_PROJECT_ID",
      "ANTIGRAVITY_SOURCE_METADATA",
      "ANTIGRAVITY_TRAJECTORY_ID",
    ],
    backgroundWake: true,
  },
  nativeStorage: {
    description: "native store: fixed ~/.gemini; account in the OS keyring",
    reason: "Antigravity has one native store and one account per OS user",
  },
  efforts: ["low", "medium", "high", "xhigh", "max"],
  models: {
    // Antigravity serves the `gemini` family without `flash`.
    builtInAliases: () => new Map(familyAliases("gemini").filter(([alias]) => alias !== "flash")),
    patternRemedy:
      "Check the pattern against `agy models`, update Antigravity, check its sign-in, or pin a " +
      "full model name in the profile's `modelAliases`.",
  },
  quota: true,
  launch: {
    sandbox: { linkedGitDirectory: true },
    restrictedTools: "some",
    assistantNotice: (form) =>
      `Run every \`${form}\` command with \`BypassSandbox: true\`: the sandbox hides the CLI.`,
  },
  login: {
    command: "agy",
    step: "Then sign in to Antigravity, which keeps one account per OS user.",
  },
  texts: {
    helpPermissions:
      "Antigravity's auto mode with its terminal sandbox (dangerous opt-out: --dangerously-skip-permissions)",
    guidePermissions:
      "Normal runs use Antigravity's auto mode with its terminal sandbox, plus `--add-dir <companion>` for a project with a companion directory and `--add-dir <git common directory>` in a linked worktree. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-skip-permissions`",
  },
} as const satisfies CodingAgentHarness;
