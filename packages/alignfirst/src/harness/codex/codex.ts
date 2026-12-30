import { join } from "node:path";

import type { CodingAgentHarness } from "../harness.js";
import { familyAliases } from "../model-families.js";

export const codex = {
  id: "codex",
  name: "Codex",
  platform: "codingAgent",
  markers: [{ name: "CODEX_THREAD_ID" }],
  executable: "codex",
  session: {
    idVariable: "CODEX_THREAD_ID",
    variables: [
      "CODEX_SESSION_ID",
      "CODEX_CI",
      "CODEX_SANDBOX_NETWORK_DISABLED",
      "CODEX_TOOL_CALL_ID",
      "CODEX_VERSION",
    ],
    backgroundWake: false,
  },
  nativeStorage: { variable: "CODEX_HOME" },
  efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  models: {
    builtInAliases: () => new Map(familyAliases("gpt")),
    patternRemedy: "Update the Codex CLI, or pin a full slug in the profile's `modelAliases`.",
  },
  quota: true,
  launch: {
    sandbox: {},
    restrictedTools: "some",
    // `codex exec` exits when its turn ends, stopping the agent's subagents and background commands.
    // The other harnesses wait for them and wake the agent.
    newSessionNotice:
      "You run non-interactively. When your turn ends, the process exits and kills every subagent " +
      "and background command still running. Before ending your turn, wait for each one you started " +
      "and check its result.",
    assistantRefusal:
      "`codex exec` exits when its turn ends, which kills the background runs an assistant depends on",
  },
  login: { command: "codex login" },
  texts: {
    helpPermissions:
      "--sandbox workspace-write (dangerous opt-out: --dangerously-bypass-approvals-and-sandbox)",
    guidePermissions:
      "Normal runs use `--sandbox workspace-write`, plus `--add-dir <companion>` for a project with a companion directory. `profile.skipPermissions: true` in `{{ALIGNFIRST_HOME}}/settings.json` selects `--dangerously-bypass-approvals-and-sandbox`",
  },
  skills: { root: ({ home }) => join(home, ".codex", "skills") },
} as const satisfies CodingAgentHarness;
