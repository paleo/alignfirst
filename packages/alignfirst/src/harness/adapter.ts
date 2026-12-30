import type { AgentAdapter } from "./agent-adapter.js";

/** What the CLI does with a coding agent. */
export interface HarnessAdapter {
  agent: AgentAdapter;
}
