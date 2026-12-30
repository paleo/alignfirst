import type { CodingAgentHarness } from "../harness.js";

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
} as const satisfies CodingAgentHarness;
