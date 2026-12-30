import type { CodingAgentHarness } from "../harness.js";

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
} as const satisfies CodingAgentHarness;
