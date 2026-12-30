import { dirname } from "node:path";

import type { CodingAgentHarness, SandboxedLaunch } from "../harness.js";
import { LATEST } from "../model-families.js";

export const grok = {
  id: "grok",
  name: "Grok Build",
  platform: "codingAgent",
  markers: [{ name: "GROK_AGENT", value: "1" }],
  executable: "grok",
  session: {
    idVariable: "GROK_SESSION_ID",
    variables: [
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
    backgroundWake: true,
  },
  nativeStorage: { variable: "GROK_HOME" },
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  models: {
    builtInAliases: () => new Map([["grok", `grok-${LATEST}`]]),
    patternRemedy:
      "Check the pattern against `grok models`, update Grok Build, check its sign-in, or pin a " +
      "full model name in the profile's `modelAliases`.",
  },
  quota: true,
  launch: {
    sandbox: { refuse: refuseSiblingCompanion },
    restrictedTools: "some",
  },
  login: { command: "grok login" },
  texts: {
    helpPermissions:
      "--permission-mode auto (dangerous opt-out: --always-approve). Normal new sessions add the companion with --add-dir; resumes keep their folders. Saved folder trust is honored.",
    guidePermissions:
      "Normal runs use `--permission-mode auto`. New sessions in that mode add the companion with `--add-dir`; resumes keep their folders. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--always-approve`. Saved folder trust is honored",
  },
} as const satisfies CodingAgentHarness;

function refuseSiblingCompanion({
  cwd,
  companion,
  newSession,
}: SandboxedLaunch): string | undefined {
  if (!newSession || companion === undefined) return;
  if (dirname(companion.canonical) !== dirname(cwd)) return;
  return (
    `Error: Grok Build auto mode cannot add the companion ${companion.registered} beside ${cwd}. ` +
    "Move the companion under a different parent directory and update its registration."
  );
}
