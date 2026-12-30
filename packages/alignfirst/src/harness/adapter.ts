import type { CodingProfile } from "../code/code-settings.js";
import type { InspectionLine } from "../inspection-line.js";
import type { AgentAdapter } from "./agent-adapter.js";
import type { ModelCatalog } from "./model-catalog.js";
import type { NativeQuotaReader } from "./quota-reader.js";

/** What the CLI does with a coding agent. */
export interface HarnessAdapter {
  agent: AgentAdapter;
  catalog?: ModelCatalog;
  quota?: NativeQuotaReader;
  /** The lines of the harness in `alignfirst doctor`. */
  inspect?(profiles: readonly InspectedProfile[], ctx: InspectionContext): InspectionLine[];
}

/** An enabled profile of the harness. */
export interface InspectedProfile {
  name: string;
  profile: CodingProfile;
  /** The environment its runs receive. */
  env: NodeJS.ProcessEnv;
}

export interface InspectionContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
}
