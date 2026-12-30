import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import {
  DEFAULT_QUOTA_PROCESS_ADAPTER,
  type QuotaContext,
  type QuotaProcessAdapter,
  type QuotaReport,
} from "../harness/quota-reader.js";
import { CODING_AGENTS, codingAgent, type QuotaSource } from "../harness/registry.js";

const QUOTA_TIMEOUT_MS = 30_000;

export const readQuota: QuotaReader = createQuotaReader();

export type QuotaReader = (source: QuotaSource, context: QuotaContext) => Promise<QuotaReport>;

export function createQuotaReader(
  adapter: QuotaProcessAdapter = DEFAULT_QUOTA_PROCESS_ADAPTER,
  timeoutMs = QUOTA_TIMEOUT_MS,
): QuotaReader {
  return async (source, context) => {
    try {
      return await HARNESS_ADAPTERS[source].quota(context, adapter, timeoutMs);
    } catch (error) {
      if (error instanceof Error && isSourceDiagnostic(error.message)) throw error;
      throw new Error(
        `${codingAgent(source).name} quota command failed; ` +
          "check that the native CLI is installed and authenticated in the selected configuration.",
      );
    }
  };
}

// A source's own diagnostic names the native CLI.
function isSourceDiagnostic(message: string): boolean {
  return CODING_AGENTS.some(({ name }) => message.startsWith(`${name} `));
}
