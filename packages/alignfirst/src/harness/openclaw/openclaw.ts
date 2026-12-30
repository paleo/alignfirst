import type { Harness } from "../harness.js";

export const openclaw = {
  id: "openclaw",
  name: "OpenClaw",
  platform: "openclaw",
  markers: [{ name: "OPENCLAW_SHELL", value: "exec" }],
} as const satisfies Harness;
