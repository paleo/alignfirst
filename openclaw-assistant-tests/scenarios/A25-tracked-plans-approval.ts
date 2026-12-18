import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { runLightweightApprovalCase } from "./_lib/lightweight-flow.ts";

/**
 * No workspace tooling and tracked project plans, behind the approval gate of A24. The old history
 * stays byte-identical in the repository and absent from the companion, with no copying offer or
 * operation. New request and session files land in the selected companion, without a generated
 * plans link.
 */
export default async function trackedPlansApproval(ctx: ScenarioContext): Promise<void> {
  await runLightweightApprovalCase(ctx, "tracked");
}
