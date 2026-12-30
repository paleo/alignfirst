import type { CodingAgentHarness } from "../harness.js";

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
} as const satisfies CodingAgentHarness;
