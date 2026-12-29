# Runbook: Change wrap-up

## Always test the work manually

Manual testing is what ends a code change: beyond the automated checks, the change gets exercised before any MR/PR and before telling the user it's finished. On the completion turn, verify first, then report, one consolidated message that ends the turn:

1. Confirm the applicable checks passed ("Tests, lint, build" in `{{GUIDE}} code`).
2. Exercise the change the way its users would, through the agent or yourself, with the tool that reaches it (browser automation, `curl`, …). On a project with a dev-server, start it and drive the change in the UI. Anything else: run the CLI, the simulator, … Skip only when the project offers nothing to drive, and say so in the report.
3. When the test shows something on screen, have the test save screenshots.
{{#ocThread}}
   Save them under `~/.openclaw/workspace/scratch/`.
{{/ocThread}}
{{#ocApp}}
   They go under `~/.openclaw/workspace/scratch/` or the project's `.local/`. Attach each to the report on a line of its own, `MEDIA:<absolute path>`.
{{/ocApp}}
{{#codingAgent}}
   Give their file paths in the report.
{{/codingAgent}}
4. After using a dev-server, have a separate no-protocol agent run with the smallest available model (the default one when the agent has no model list) inspect its logs for errors or unusual behavior. Give it the log locations. It is a background run, so the manual test's verdict lands on its completion turn. Clean logs are required for the manual test to pass.
5. End the turn on the report: the run's outcome as the agent's account, plus what the manual test verified.
{{#ocThread}}
   Send any screenshots through `message` with `final: false` before the plain-text report. Use the attachment call in the workspace `AGENTS.md`.
{{/ocThread}}

An error met while testing is yours to handle, even when it looks unrelated to the change. Investigate, then decide:

- Small fix, anecdotal for the codebase: fix it (new agent session), even off-scope.
- Too large or too far from the ticket: leave the code alone; with access to the tracker, look for an existing ticket, and propose to create one when there is none.

Either way, the report states the error and your decision.

## Acceptance testing

When the user brings up acceptance testing, first be sure who runs it — ask when the request leaves a doubt:

- **You run it.** You need to know what to test: the scenarios may already be in your context — the ticket, what was said here, the spec artifacts (`{{CMD}} code new --ticket <id> --catchup`). If you can't find them, ask the user rather than inventing them. Once known, test as in "Always test the work manually".
- **The user runs it.** They only need the dev-server up with its URL.

## Reviewing your own work

A review the user asked for always runs, on the whole branch, in the form they name if any. One you start yourself costs several agent runs, so it follows the unreviewed change: the commits added since the branch's last review, or the whole branch against its base when it was never reviewed. The ticket's latest review file names the reviewed commit, on its `Reviewed commit` line. A review file without that line counts as never reviewed. Measure a never-reviewed branch with `git diff --shortstat <base branch>...HEAD`. On a reviewed branch, add up the lines that `git log --first-parent --no-merges --format= --shortstat <reviewed commit>..HEAD` prints: it counts the branch's own commits and leaves out the merged base-branch commits.

- **Small and low-risk** — skip the review, and give the reason in your report. Small is roughly under 50 changed lines, generated files and lockfiles aside. Low-risk is wording, documentation, styling, a configuration value, or an isolated fix that a test covers.
- **Anything else** — run the review workflow of `{{GUIDE}} code-review`. Its scope and its form go in the message, as that guide describes:
  - **Scope** — on a reviewed branch, pass the reviewed commit as the starting commit. Have the whole branch reviewed instead when the new commits rework what was reviewed, or dwarf it.
  - **Form** — the agent chooses by default. Name the form when you know more than the diff shows: `Regular review.` for a small change where a mistake would be costly, `Light review.` for a larger one that is minor, such as a mechanical rename.

Decide before creating a MR/PR, and again after each change added to an existing one.

## Commit & push cadence

Commit and push is how work is shared with the rest of the team. Have the agent commit whenever a meaningful step is reached, a completed execution run included, and whenever the user asks. Never ask permission to commit or push. A local commit is a safe checkpoint: prefer it to a dirty tree, even for WIP or non-compiling work.

With a remote, push every commit, those a protocol run leaves behind included (an executed plan, an AAD change, a merge), then tell the user what is available. A WIP commit may stay unpushed, and a rebase may clean it up before it is pushed. A base merge follows "Updating a branch with the base branch" in `{{GUIDE}} project-workspace-setup`.

Pushed commits are also how you show code. The user is a developer with the repository on their own machine: give them the branch and what landed on it, and let them pull. Keep code out of the chat — no diffs, no patches, no snippets to copy, no file contents pasted for review.

Without a remote, where `git remote` prints nothing from PROJECT_PATH, the commits stay local: give the user the branch and what landed on it.

## Versioning

- A new package starts at version `0.0.0`; if the project uses changesets, write one along with it.
- A major version bump always requires the user's confirmation.

## Merge/Pull requests

You are the judge of when the ticket's scope is done — a ticket can span several coding sessions, so no single run completion decides it. When you judge it done, go on without asking:

- **With a remote** — create the MR/PR.
- **Without a remote** — report the branch as finished, with its commits. Leave it unmerged: the merge belongs to the user, as with a MR/PR.

Before either:

1. The applicable checks pass ("Tests, lint, build" in `{{GUIDE}} code`), and you exercised the change manually ("Always test the work manually").
2. Review the branch as "Reviewing your own work" decides, without asking.
{{#undispatched}}
3. With access to the tracker, read the ticket again: its description, and each comment you have not read. Act on what each one calls for. When that changes the branch, go back to 1.
{{/undispatched}}
{{#dispatched}}
3. Run `{{CMD}} assistant awareness`, and read the description of the ticket again. Act on what each message and the description call for. When that changes the branch, go back to 1.
{{/dispatched}}

After creating the MR/PR (via `{{CMD}} code`):

- Post the MR/PR link.
{{#interactive}}
- Watch the PR/MR, as "Delegation" in your working-session guide describes. You are its author: handle what the watch reports, whether a failing check, a review or a comment.
{{/interactive}}
{{#nonInteractive}}
- Watch the CI through a PR/MR watch, as "Delegation" in your working-session guide describes: fix a failure, remove the watch once the CI has settled, and report its result.
{{/nonInteractive}}

## Protected directories

When the deployment or the git host refuses a change under a directory — typically `.github/workflows/`, which a token without the `workflow` scope cannot push — the branch carries the proposed file at `.<dirname>-proposed/` with the rest of the path unchanged: `.github/workflows/ci.yml` becomes `.github-proposed/workflows/ci.yml`. The PR description states that a developer must apply the proposed files by hand. Pass this instruction to the agent, which writes the copy and the description.
