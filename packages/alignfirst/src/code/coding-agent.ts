import type { CodingAgentId } from "../harness/registry.js";
import { createAgyAdapter } from "./agy-agent.js";
import { createClaudeAdapter } from "./claude-agent.js";
import { createCodexAdapter } from "./codex-agent.js";
import { createGrokAdapter } from "./grok-agent.js";
import { createPiAdapter } from "./pi-agent.js";
import type { AgentAdapter } from "./run-agent.js";

export function createAgentAdapter(agent: CodingAgentId): AgentAdapter {
  switch (agent) {
    case "claude":
      return createClaudeAdapter();
    case "codex":
      return createCodexAdapter();
    case "pi":
      return createPiAdapter();
    case "agy":
      return createAgyAdapter();
    case "grok":
      return createGrokAdapter();
  }
}
