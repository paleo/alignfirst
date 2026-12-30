import { join } from "node:path";

import type { CodingAgentHarness } from "../harness.js";
import { CLAUDE_DEFAULT_MODELS } from "../model-families.js";

export const claude = {
  id: "claude",
  name: "Claude Code",
  platform: "codingAgent",
  markers: [{ name: "CLAUDECODE", value: "1" }],
  executable: "claude",
  session: {
    idVariable: "CLAUDE_CODE_SESSION_ID",
    // A bounded list, not a `CLAUDE_*` prefix: user settings such as `CLAUDE_CODE_USE_BEDROCK` pass
    // through. `AI_AGENT` names the agent that runs a command, so the child never inherits it.
    variables: [
      "AI_AGENT",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SESSION_ATTENDED",
      "CLAUDE_PID",
      "CLAUDE_EFFORT",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_CODE_EXECPATH",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",
      "CLAUDE_CODE_CHILD_NOTES_DIR",
      "CLAUDE_CODE_STARTER_MAY_HOLD_CONNECTOR_FILE",
      "CLAUDE_CODE_BRIDGE_SESSION_ID",
      "CLAUDE_CODE_HOST_WORKTREE",
      "CLAUDE_CODE_HOST_WORKTREE_FENCE",
      "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
      "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
    ],
    backgroundWake: true,
  },
  nativeStorage: { variable: "CLAUDE_CONFIG_DIR" },
  efforts: ["low", "medium", "high", "xhigh", "max"],
  models: {
    builtInAliases: () => new Map(CLAUDE_DEFAULT_MODELS.map((alias) => [alias, alias])),
  },
  quota: true,
  launch: {
    // After the agent's turn, `claude -p` waits for its background work, but stops it after 10
    // minutes of idle waiting by default. `0` waits until the work ends.
    env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" },
    sandbox: {},
    restrictedTools: "none",
  },
  login: { command: "claude", step: "Then run `/login` in Claude Code." },
  texts: {
    helpPermissions: "--permission-mode auto (dangerous opt-out: --dangerously-skip-permissions)",
    guidePermissions:
      "Normal runs use `--permission-mode auto`, plus `--add-dir <companion>` for a project with a companion directory. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-skip-permissions`",
  },
  skills: { root: ({ home }) => join(home, ".claude", "skills"), linked: true },
} as const satisfies CodingAgentHarness;
