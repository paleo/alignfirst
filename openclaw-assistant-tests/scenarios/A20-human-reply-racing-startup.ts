import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { setupCodingAgentMock } from "./_lib/mock-coding-agent.ts";
import { setupGhMock } from "./_lib/mock-gh.ts";
import { NIMBUS_PROJECT_PATH } from "./_lib/project-fixtures.ts";
import { waitForProjectListing } from "./_lib/project-lifecycle.ts";
import { resetFixtures } from "./_lib/reset-fixture.ts";
import { waitForSetupAck } from "./_lib/setup-ack.ts";
import { expectTakeoverReaction } from "./_lib/takeover-reaction.ts";
import { bootstrapThreadFromChannel, sendInThread } from "./_lib/thread-bootstrap.ts";
import { runWorkspaceFlow } from "./_lib/workspace-flow.ts";

const PROJECT = "nimbus";
const TICKET_ID = "ABC-0200";

/**
 * A genuine missing-value reply arrives as soon as the native starter is visible. This startup race
 * stays separate from the explicit hold of A08.
 */
export default async function humanReplyRacingStartup(ctx: ScenarioContext): Promise<void> {
  ctx.log(`channel: ${ctx.channel}, conversationId: ${ctx.conversationId}`);
  await resetFixtures(ctx);
  const codingAgent = setupCodingAgentMock(ctx);
  setupGhMock(ctx);

  const starter = await bootstrapThreadFromChannel(ctx, {
    text: `Nous avons un travail à faire sur ${PROJECT}, mais le ticket arrive juste après.`,
    project: PROJECT,
    projectPath: NIMBUS_PROJECT_PATH,
    afterStarter: async (threadId) => {
      await sendInThread(
        ctx,
        threadId,
        `Ticket ${TICKET_ID}. Passe le bouton d'export en gras et commence immédiatement.`,
      );
    },
  });
  await expectTakeoverReaction(ctx, starter);

  const ack = await waitForSetupAck(ctx, {
    threadId: starter.threadId,
    prevId: starter.match.id,
    sinceCursor: starter.nextCursor,
    timeoutMs: 240_000,
  });
  await runWorkspaceFlow(ctx, codingAgent, {
    projectPath: NIMBUS_PROJECT_PATH,
    ticketId: TICKET_ID,
    prevStep: ack,
  });
  await waitForProjectListing(ctx, "channel session lists the projects");

  ctx.markScenarioAsEnded("PASS");
  ctx.log("PASS");
}
