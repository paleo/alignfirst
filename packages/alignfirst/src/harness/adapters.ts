import type { HarnessAdapter } from "./adapter.js";
import { createAgyAdapter } from "./agy/agy-agent.js";
import { agyCatalog } from "./agy/agy-catalog.js";
import { readAgyQuota } from "./agy/agy-quota.js";
import { createClaudeAdapter } from "./claude/claude-agent.js";
import { readClaudeQuota } from "./claude/claude-quota.js";
import { createCodexAdapter } from "./codex/codex-agent.js";
import { codexCatalog } from "./codex/codex-catalog.js";
import { readCodexQuota } from "./codex/codex-quota.js";
import { createGrokAdapter } from "./grok/grok-agent.js";
import { grokCatalog } from "./grok/grok-catalog.js";
import { readGrokQuota } from "./grok/grok-quota.js";
import type { CodingAgentHarness } from "./harness.js";
import type { ModelCatalog } from "./model-catalog.js";
import { createPiAdapter } from "./pi/pi-agent.js";
import { piCatalog } from "./pi/pi-catalog.js";
import { inspectPiJobs } from "./pi/pi-jobs-check.js";
import type { NativeQuotaReader } from "./quota-reader.js";
import type { CodingAgentId, DescriptionOf } from "./registry.js";

export const HARNESS_ADAPTERS: { [K in CodingAgentId]: AdapterOf<DescriptionOf<K>> } = {
  claude: { agent: createClaudeAdapter(), quota: readClaudeQuota },
  codex: { agent: createCodexAdapter(), catalog: codexCatalog, quota: readCodexQuota },
  pi: { agent: createPiAdapter(), catalog: piCatalog, inspect: inspectPiJobs },
  agy: { agent: createAgyAdapter(), catalog: agyCatalog, quota: readAgyQuota },
  grok: { agent: createGrokAdapter(), catalog: grokCatalog, quota: readGrokQuota },
};

/** Requires the catalog and the quota reader that the description announces. */
type AdapterOf<H extends CodingAgentHarness> = HarnessAdapter &
  (H["models"] extends { patternRemedy: string } ? { catalog: ModelCatalog } : unknown) &
  (H["quota"] extends true ? { quota: NativeQuotaReader } : unknown);
