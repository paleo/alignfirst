import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { runLightweightApprovalCase } from "./_lib/lightweight-flow.ts";

/**
 * No workspace tooling, missing plans and explicit no-ticket work. Registration, plans and Git
 * state stay unchanged until approval. Companion preparation and its explicit selection come first,
 * then the side ticket and the request capture, then the real worktree, from which coding runs.
 */
export default async function missingPlansApproval(ctx: ScenarioContext): Promise<void> {
  await runLightweightApprovalCase(ctx, "missing");
}
