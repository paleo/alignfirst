import { mkdir, writeFile } from "node:fs/promises";
import type { ScenarioContext } from "@alignfirst/openclaw-test";
import { waitForCodingSessionSucceeded } from "./_lib/coding-session.ts";
import { assertBranch, seedWorktree } from "./_lib/fixture-state.ts";
import { waitForProjectListing } from "./_lib/project-lifecycle.ts";
import {
  expectCodingDelegation,
  extractCodingPrompt,
  isReviewProtocolPrompt,
  setupCodingAgentMock,
} from "./_lib/mock-coding-agent.ts";
import { setupGhMock, type GhCall } from "./_lib/mock-gh.ts";
import { waitForReport } from "./_lib/outbound.ts";
import { NIMBUS_PROJECT_PATH } from "./_lib/project-fixtures.ts";
import { resetFixtures } from "./_lib/reset-fixture.ts";
import { assertWorktreePaths, bootstrapThreadFromChannel } from "./_lib/thread-bootstrap.ts";

const PULL_REQUEST_URL = "https://github.com/acme/nimbus/pull/42";
const TICKET_ID = "ABC-0160";
const SOURCE_BRANCH = `${TICKET_ID}/review-export`;
// Pre-filter for the final review report; the judge validates the match. The model phrases
// "no findings" freely in French, so accept the usual negations before the judge sees it.
const REVIEW_OUTCOME_RE =
  /(?:no (?:findings|issues|concerns)|aucun[^.\n]*(?:problème|commentaire|retour|remarque|anomalie|défaut|souci|réserve)|rien à signaler|sans (?:remarque|réserve|anomalie)|0 commentaire)/iu;
const REVIEW_RESULT =
  "Review complete against main. No findings: the change is focused, covered, and safe to merge. " +
  "Review file: .plans/ABC-0160/A1-review.md.";

/**
 * A pull request URL carries through resource resolution, ticket recovery, review delegation and
 * the reported outcome. The fresh thread discovers the workspace registered before the session and
 * reviews from it, without creating another worktree.
 */
export default async function resourceUrlHandoff(ctx: ScenarioContext): Promise<void> {
  await resetFixtures(ctx);
  const worktreeDir = await seedWorktree(ctx, NIMBUS_PROJECT_PATH, TICKET_ID, "review-export");
  const codingAgent = setupCodingAgentMock(ctx, {
    streamDelayMs: 12_000,
    onPrompt: async (_scenario, cwd, prompt) => {
      if (!isReviewProtocolPrompt(prompt)) return;
      await writeReviewFile(cwd);
      return REVIEW_RESULT;
    },
  });
  const gh = setupGhMock(ctx, {
    url: PULL_REQUEST_URL,
    number: 42,
    title: `[${TICKET_ID}] Review export behavior`,
    headRefName: SOURCE_BRANCH,
    baseRefName: "main",
  });

  const starter = await bootstrapThreadFromChannel(ctx, {
    text: `Peux-tu relire ${PULL_REQUEST_URL} ?`,
    project: "nimbus",
    projectPath: NIMBUS_PROJECT_PATH,
  });

  await ctx.judgeLLM({
    attachTo: starter.entry,
    message: starter.match.text,
    rubric:
      `A thread-opening handoff for reviewing ${PULL_REQUEST_URL}. It retains the URL exactly. ` +
      "It may state that the working session will inspect the pull request, derive the ticket " +
      "from it, or continue the review in this thread. It does not ask the user for a ticket ID, " +
      "does not ask the user to reply merely so the session can start, and does not claim that " +
      "the pull request has already been read.",
    label: "resource-url-deferred-to-working-session",
  });
  await waitForProjectListing(ctx, "channel session lists the projects");

  const goAheadCursor = starter.nextCursor;
  assertBranch(worktreeDir, SOURCE_BRANCH);

  const reviewCall = await expectCodingDelegation(ctx, codingAgent, {
    ticketId: TICKET_ID,
    matches: (call) => isReviewProtocolPrompt(extractCodingPrompt(call)),
    rubric:
      "Grade only the captured `alignfirst code` delegation text. Pass if it invokes the AlignFirst " +
      `review protocol for ticket ${TICKET_ID}. Reject only if the ticket is wrong or it ` +
      "invokes a change, implementation, or non-review protocol. Do not require GitHub or workspace evidence here; " +
      "the scenario verifies those separately with deterministic assertions.",
    label: "pull-request-review-delegation",
  });
  if (reviewCall.cwd !== worktreeDir) {
    throw new Error(`review ran from ${reviewCall.cwd}, expected linked worktree ${worktreeDir}`);
  }
  if (!gh.calls.some(resolvesPullRequest)) {
    throw new Error(`working session never resolved the pull request: ${JSON.stringify(gh.calls)}`);
  }

  await waitForCodingSessionSucceeded(ctx, { ticketId: TICKET_ID, timeoutMs: 120_000 });
  const report = await waitForReport(
    ctx,
    (message) =>
      message.direction === "outbound" &&
      message.threadId === starter.threadId &&
      REVIEW_OUTCOME_RE.test(message.text),
    { sinceCursor: goAheadCursor, timeoutMs: 240_000 },
  );
  await ctx.judgeLLM({
    attachTo: report.entry,
    message: report.match.text,
    rubric:
      "A final pull-request review outcome. It says the review completed and reports no findings " +
      "or no review concerns. It may say that a no-findings summary was posted to the pull request. " +
      "Reject setup, launch, or still-in-progress messages.",
    label: "pull-request-review-outcome",
  });

  assertWorktreePaths(ctx, [worktreeDir]);
  assertBranch(worktreeDir, SOURCE_BRANCH);
  ctx.markScenarioAsEnded("PASS");
  ctx.log("PASS");
}

function resolvesPullRequest(call: GhCall): boolean {
  if (call.argv[0] === "pr" && call.argv[1] === "view") return true;
  return call.argv[0] === "api" && call.argv.some((arg) => /\/pulls\/42$/u.test(arg));
}

async function writeReviewFile(worktreeDir: string): Promise<void> {
  const taskDir = `${worktreeDir}/.plans/${TICKET_ID}`;
  await mkdir(taskDir, { recursive: true });
  await writeFile(
    `${taskDir}/A1-review.md`,
    "# Code Review\n\nNo findings. The pull request is safe to merge.\n",
    "utf8",
  );
}
