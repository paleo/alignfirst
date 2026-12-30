import type { HarnessAdapter } from "./adapter.js";
import { createAgyAdapter } from "./agy/agy-agent.js";
import { createClaudeAdapter } from "./claude/claude-agent.js";
import { createCodexAdapter } from "./codex/codex-agent.js";
import { createGrokAdapter } from "./grok/grok-agent.js";
import { createPiAdapter } from "./pi/pi-agent.js";
import type { CodingAgentId } from "./registry.js";

export const HARNESS_ADAPTERS: Readonly<Record<CodingAgentId, HarnessAdapter>> = {
  claude: { agent: createClaudeAdapter() },
  codex: { agent: createCodexAdapter() },
  pi: { agent: createPiAdapter() },
  agy: { agent: createAgyAdapter() },
  grok: { agent: createGrokAdapter() },
};
