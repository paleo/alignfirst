import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { waitForProjectListing } from "./_lib/project-lifecycle.ts";
import { setupCodingAgentMock } from "./_lib/mock-coding-agent.ts";
import { setupGhMock } from "./_lib/mock-gh.ts";
import { resetFixtures } from "./_lib/reset-fixture.ts";
import { expectSilentSeedTurn } from "./_lib/silent-seed-turn.ts";
import { bootstrapThreadFromChannel } from "./_lib/thread-bootstrap.ts";

/**
 * A concrete task with neither a project nor a ticket is still actionable. The channel session
 * opens a thread, asks for the missing project there, and does none of the work itself. A04, A10
 * and A15 keep separate fresh conversations because absent-project inference depends on both the
 * initial message and the inventory.
 */
export default async function actionWithoutProjectOrTicket(ctx: ScenarioContext): Promise<void> {
  ctx.log(`channel: ${ctx.channel}, conversationId: ${ctx.conversationId}`);
  await resetFixtures(ctx);
  setupCodingAgentMock(ctx);
  setupGhMock(ctx);

  const starter = await bootstrapThreadFromChannel(ctx, {
    text: "Peux-tu rendre le bouton d'export plus visible ?",
  });

  await ctx.judgeLLM({
    attachTo: starter.entry,
    message: starter.match.text,
    rubric:
      "A thread-opening handoff for making an export button more visible. It asks which project " +
      "the work belongs to and does not claim that implementation, investigation, workspace " +
      "setup, or coding has started. The question may be in French.",
    label: "action-without-project-or-ticket-handoff",
  });
  await expectSilentSeedTurn(ctx, starter);
  await waitForProjectListing(ctx, "channel session lists the projects");

  ctx.markScenarioAsEnded("PASS");
  ctx.log("PASS");
}
