# Runbook: Code review

A code review is the review workflow below: a fresh agent session (`review` protocol) writes a review file, then an optional fix step runs in a second fresh session. Whose work is reviewed decides the rest: your own, or someone else's.

A review of your own work runs where that work happened. Every other case, a review received from outside and a follow-up included, first completes `{{GUIDE}} project-workspace-setup` on the branch concerned.

## Your own work

Your own work is what this session did before the review, nothing wider. "Reviewing your own work" in `{{GUIDE}} change-wrap-up` decides whether the review runs, its scope and its form. Before the review, when the base has new commits, the branch catches up as "Updating a branch with the base branch" in `{{GUIDE}} project-workspace-setup` describes.

Run the review and fix steps automatically: decide the fixes with the agent in the AAD discussion, then recheck when the workflow calls for it. This review stays internal, with an open PR/MR too: the fix step consumes it, nothing is posted anywhere; your report just mentions that the review-and-fix ran.

A review received from outside — a teammate's review comments on your PR/MR, a review file the user points at — takes the fix step alone, with no review run and no recheck: as the workflow describes, point the fix session at wherever the review lives (the file, or the PR/MR reference so the agent fetches the comments itself). Once the fixes are pushed, answer each review comment on the PR/MR in one line: fixed, or declined with the reason. Its reviewer resolves the thread.

## Someone else's work

Every other review the user asks for: a PR/MR, a branch or a workspace. For a branch or a workspace, take the TICKET_ID from the branch name and check for an open PR/MR on it. With one, given or found, follow the PR/MR review sequence below. Without one, the base is the ref that Step 4 of `{{GUIDE}} project-workspace-setup` selects.
{{#interactive}}
Then summarize the review file to the user — no fixes, no comments.
{{/interactive}}
{{#nonInteractive}}
Then summarize the review file in your report — no fixes, no comments.
{{/nonInteractive}}

The PR/MR review sequence:

1. Read the PR/MR via the platform CLI (`gh`, `glab`). It gives the source branch, the target branch, and usually the ticket ID (branch name, title, or description).
2. Set up or reuse a workspace on the source branch (`{{GUIDE}} project-workspace-setup`).
3. Run the `review` protocol with the target branch's fetched remote ref as base, such as `origin/develop`: the local branch may be stale. Do not fix anything unless the user explicitly asks.
4. Post the review file's findings on the PR/MR — a review request on a PR/MR implies the comments; no confirmation needed. One comment per finding, anchored at the file and line where the diff shows the related code — take the time to locate each one. One general comment for findings with no precise spot. Post yourself via the platform CLI, or delegate to the agent when navigating a huge PR would flood your context.
5. End the turn on a one-line report: the comment count and a few words on the overall outcome (e.g. "Posted 6 comments on the MR — solid branch, two real bugs.").

## Following up on a review

The author of a branch you reviewed pushes fixes and asks you to check them, or you notice new commits on that branch after your comments. This is not a new code review: the review session holds the findings, so it checks the fixes against them instead of starting over.

1. With a PR/MR, read it through the platform CLI and collect the author's replies to your comments.
2. Resume the review session without a protocol: `{{CMD}} code resume <sessionId> --message "Fixes have been pushed, please check."`, with the author's replies appended when there are any. The agent reports which findings are resolved, which remain, and its opinion on each reply. The review file stays as written.
3. Update the PR/MR discussion: resolve the thread of each fixed finding and answer on each remaining one with what is still missing. Without a PR/MR, report the outcome here instead.
4. End the turn on a one-line report: what is resolved and what remains.

## Review workflow

1. **Review** — `{{CMD}} code new --protocol review --ticket AB-123`. The agent reviews the current branch against the base branch and writes a review file; its path is in the run's result. Retain the session id.
   - **Options** — the message carries them, as in `--message "Light review. Starting commit: \`<sha>\`."`:
     - `Base branch: \`develop\`.` — the default is the repository's default branch.
     - `Starting commit: \`<sha>\`.` — the review covers the commits added after it. A review file names the commit it reviewed on its `Reviewed commit` line: pass that commit to have the later ones reviewed.
     - `Light review.` or `Regular review.` — the form. A light review is a single pass by the review session; a regular one runs four reviewers. Without a form, the agent takes the light review for a minor change and the regular one otherwise.
2. **Fix** (optional, always in a fresh session — never in the review session) — `{{CMD}} code new --protocol aad --ticket AB-123 --message "Here is a code review: \`.plans/AB-123/B1-review.md\`. What should we fix?"`. Send this message as it is, pointed at wherever the review lives: the review file, or the PR/MR whose comments carry it. The agent challenges the findings and proposes fixes; decide together what to fix, as in any AAD session. The goal is the project's code quality, and a finding is not an order. Good code balances simplicity and perfection: weigh each fix against the code it costs. Welcome a fix or an expansion that cleans things up, and decline one that costs more than the defect it removes. The agent then implements and writes a summary file.
3. **Recheck** (when the fix session fixed an Important finding or went beyond the findings; recommended after a simplification pass) — once the fixes are committed, resume the original review session without a protocol. Point at the fix summary and list unchanged findings with a few words of rationale each. Ask the reviewer to check the fixes, look for regressions they introduced, say whether each fix is proportionate to its finding, and assess those decisions. Ask it to then set the `Reviewed commit` line of its review file to the commit it checked. You decide what to do with its feedback.

After the fix step, "Simplification pass" below tells whether the change needs one. A pass comes before the recheck, which then covers its result.

Skip the fix step when the review is informational or has no finding. A review with nits alone still gets it: many nits improve the code.

## Simplification pass

Review fixes add code, round after round, and a change can drift into over-engineering. Before the first fix step, note the reviewed commit and the lines the change adds. Measure the growth after each round.

When you judge the growth to be over-engineering, run a simplification pass: one fresh AAD session, by default on a bigger available model. Launch it with `{{CMD}} code new --protocol aad --ticket AB-123 --model <model> --message "Review fixes grew this change from +<before> to +<after> added lines since \`<sha>\`. Base branch: \`main\`. Challenge the over-engineering of the whole change: what should we simplify?"`.

Decide the simplifications with the agent, as in any AAD session. Good code balances simplicity and perfection: keep what makes the code proper and robust, and remove what the change does not need. Unit tests can be most of the growth: shrink them to what matters.

A pass rewrites code you tested: exercise the change again, as `{{GUIDE}} change-wrap-up` describes. You own the outcome: judge the feedback of the recheck that follows, or of a later review, and do what is reasonable. Give the size before and after the pass in your report.
