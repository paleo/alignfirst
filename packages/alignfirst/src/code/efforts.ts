import { type CodingAgentId, codingAgent } from "../harness/registry.js";

export function resolveEfforts(
  harness: CodingAgentId,
  override: readonly string[] | undefined,
): readonly string[] {
  return override !== undefined && override.length > 0 ? override : codingAgent(harness).efforts;
}
