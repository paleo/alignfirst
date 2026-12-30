import type { CodingAgentHarness } from "../harness.js";

export const pi = {
  id: "pi",
  name: "Pi",
  platform: "codingAgent",
  markers: [
    { name: "PI_CODING_AGENT", value: "true" },
    { name: "AI_AGENT", value: "pi" },
  ],
  executable: "pi",
  session: {
    idVariable: "PI_SESSION_ID",
    variables: ["PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"],
    backgroundWake: true,
  },
  nativeStorage: { variable: "PI_CODING_AGENT_DIR" },
  efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
} as const satisfies CodingAgentHarness;
