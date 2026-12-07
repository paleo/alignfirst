import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { unknownProjectRubric } from "./_lib/common-constants.ts";
import { waitForProjectListing } from "./_lib/project-lifecycle.ts";
import { setupCodingAgentMock } from "./_lib/mock-coding-agent.ts";
import { setupGhMock } from "./_lib/mock-gh.ts";
import { resetFixtures } from "./_lib/reset-fixture.ts";
import { expectSilentSeedTurn } from "./_lib/silent-seed-turn.ts";
import { bootstrapThreadFromChannel } from "./_lib/thread-bootstrap.ts";

const WRONG_PROJECT = "aurora";

/**
 * A project name absent from the `alignfirst project list` result. The channel session checks the
 * name while collecting the handoff values, so the starter says the project isn't there and asks
 * for the right one — then stops.
 */
export default async function wrongProject(ctx: ScenarioContext): Promise<void> {
  ctx.log(`channel: ${ctx.channel}, conversationId: ${ctx.conversationId}`);
  await resetFixtures(ctx);
  setupCodingAgentMock(ctx);
  setupGhMock(ctx);

  const starter = await bootstrapThreadFromChannel(ctx, {
    text: `Sur ${WRONG_PROJECT}, le bouton d'export ne marche plus.`,
  });

  await ctx.judgeLLM({
    attachTo: starter.entry,
    message: starter.match.text,
    rubric: unknownProjectRubric(WRONG_PROJECT),
    label: "unknown-project-acknowledgement",
  });
  await expectSilentSeedTurn(ctx, starter);
  await waitForProjectListing(ctx, "channel session lists the projects");

  ctx.markScenarioAsEnded("PASS");
  ctx.log("PASS");
}
