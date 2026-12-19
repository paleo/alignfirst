import type { CodingAgent } from "./coding-agent.js";

// Antigravity has one native store and one account per OS user: no variable moves them.
export const CONFIG_DIRECTORY_VARIABLES = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  pi: "PI_CODING_AGENT_DIR",
  agy: undefined,
  grok: "GROK_HOME",
} as const satisfies Readonly<Record<CodingAgent, string | undefined>>;

// What each harness gives the commands it runs. Detection and the child environment read the same
// table, so every detection marker is stripped.
export const HARNESS_ENVIRONMENTS: Record<CodingAgent, HarnessEnvironment> = {
  claude: {
    markers: [{ name: "CLAUDECODE", value: "1" }],
    sessionIdVariable: "CLAUDE_CODE_SESSION_ID",
    // A bounded list, not a `CLAUDE_*` prefix: user settings such as `CLAUDE_CODE_USE_BEDROCK` pass
    // through. `AI_AGENT` names the agent that runs a command, so the child never inherits it.
    sessionVariables: [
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
  },
  codex: {
    markers: [{ name: "CODEX_THREAD_ID" }],
    sessionIdVariable: "CODEX_THREAD_ID",
    sessionVariables: [
      "CODEX_SESSION_ID",
      "CODEX_CI",
      "CODEX_SANDBOX_NETWORK_DISABLED",
      "CODEX_TOOL_CALL_ID",
      "CODEX_VERSION",
    ],
  },
  pi: {
    markers: [
      { name: "PI_CODING_AGENT", value: "true" },
      { name: "AI_AGENT", value: "pi" },
    ],
    sessionIdVariable: "PI_SESSION_ID",
    sessionVariables: ["PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"],
  },
  agy: {
    markers: [{ name: "ANTIGRAVITY_AGENT", value: "1" }],
    sessionIdVariable: "ANTIGRAVITY_CONVERSATION_ID",
    sessionVariables: [
      "ANTIGRAVITY_AGENTAPI_EXE",
      "ANTIGRAVITY_APP_DATA_DIR",
      "ANTIGRAVITY_CSRF_TOKEN",
      "ANTIGRAVITY_LS_ADDRESS",
      "ANTIGRAVITY_LS_VERSION",
      "ANTIGRAVITY_PROJECT_ID",
      "ANTIGRAVITY_SOURCE_METADATA",
      "ANTIGRAVITY_TRAJECTORY_ID",
    ],
  },
  grok: {
    markers: [{ name: "GROK_AGENT", value: "1" }],
    sessionIdVariable: "GROK_SESSION_ID",
    sessionVariables: [
      "GROK_AGENT_HOST_ALLOW_BACKGROUND_OPERATOR",
      "GROK_AGENT_HOST_BACKEND",
      "GROK_AGENT_HOST_HEADLESS_RETRY_DEADLINE_SECS",
      "GROK_AGENT_HOST_KILL_TASK",
      "GROK_AGENT_HOST_RUN_KIND",
      "GROK_AGENT_HOST_SYSTEM_CA",
      "GROK_HOST_SERVER_HOOK_ENV",
      "GROK_HOST_SERVER_LAUNCHER_LOGIN",
      "GROK_HOST_SERVER_REMOTE_SETTINGS_FILE",
      "GROK_HOST_SERVER_REMOTE_SETTINGS_SNAPSHOT",
      "GROK_LEGACY_STORAGE_IMPORT",
      "GROK_PERMISSION_ASK_LOCAL_READS",
      "GROK_PERMISSION_CLIENT_IDENTIFIER",
      "GROK_PERMISSION_CLI_RULES",
      "GROK_PERMISSION_READ_ONLY_GROK_HOME",
      "GROK_PERMISSION_REMEMBER_APPROVALS",
      "GROK_PERMISSION_SANDBOX_LOCK",
      "GROK_PERMISSION_TEAM_LOCK",
      "GROK_PERMISSION_WORKTREE_APPROVALS",
      "GROK_PERMISSION_WRITE_AREA",
      "GROK_SANDBOX_HOST_SERVER_PROFILE",
      "GROK_SANDBOX_HOST_SERVER_ROOT",
      "GROK_SANDBOX_HOST_SERVER_TRUST_KEY",
      "GROK_SESSION_IDLE_UNLOAD_DELAY_MS",
      "CURSOR_AGENT",
      "CURSOR_API_ENDPOINT",
      "CURSOR_CONVERSATION_ID",
      "CURSOR_REQUEST_ID",
      "CURSOR_RIPGREP_PATH",
      "AGENT_TRANSCRIPTS",
      "__CURSOR_SANDBOX_ENV_RESTORE",
    ],
  },
};

export interface HarnessEnvironment {
  // One matching marker identifies a session of the harness.
  markers: readonly EnvironmentMarker[];
  // The identity of the session, which the caller identity of the CLI reads.
  sessionIdVariable: string;
  // What the harness gives the commands it runs, besides its markers.
  sessionVariables: readonly string[];
}

export interface EnvironmentMarker {
  name: string;
  // Absent: any nonempty value matches.
  value?: string;
}
