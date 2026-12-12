# Runbook: Project workspace setup

{{#interactive}}
The setup phase of a working session decides the workplace and gets it ready before the request is handled. The message that ends the setup turn carries the `[WORKSPACE]` banner (Step 4) and what you did or launched, or the question Step 2 or Step 5 asks the user.
{{/interactive}}
{{#nonInteractive}}
The setup phase of a working session decides the workplace and gets it ready before the request is handled.
{{/nonInteractive}}

## Prerequisite — before Step 1

Run `{{GUIDE}} code`, the delegation guide, when this session has not read it yet. A status request needs it too.

## Step 1 — Requirements

{{#interactive}}
You need PROJECT, PROJECT_PATH and TICKET_ID, and the session workplace when there is one: Step 2 defines it. Ask the user for a missing PROJECT, PROJECT_PATH or TICKET_ID before going further.
{{/interactive}}
{{#nonInteractive}}
You need PROJECT, PROJECT_PATH and TICKET_ID, and the session workplace when there is one: Step 2 defines it. Ask for a missing PROJECT, PROJECT_PATH or TICKET_ID through the question channel before going further.
{{/nonInteractive}}

## Step 2 — Decide the workplace

The **session workplace** is the worktree and branch where the session started, when they belong to the task's project.
{{#ocThread}}
A thread has none.
{{/ocThread}}
{{#conversation}}
A session started elsewhere, in a hub repository or in another project, has none.
{{/conversation}}
{{#ocApp}}
A conversation started in the agent workspace has none either.
{{/ocApp}}

The workplace is the first case that matches:

1. **The user's request or the instructions name the place** — a directory, a branch or a workspace: work there. Step 4 finds or attaches a named branch rather than choosing another ticket branch.
2. **A workplace already serves the ticket** — the session's branch carries TICKET_ID, or a `[WORKSPACE]` banner posted here for PROJECT records a workplace whose branch does: work there, in place.
{{#ocThread}}
   A banner found in the thread's history counts, including when a fresh session takes over an old thread.
{{/ocThread}}
3. **The session's worktree is a fresh harness worktree** — a clean linked worktree, on a detached HEAD or on a branch that carries no ticket ID, with no commit beyond the freshly fetched default branch. OpenClaw (branch `openclaw/<name>`) and coding-agent harnesses create such worktrees. Work in place on the ticket branch, without asking. First run Step 4's branch check and worktree check for TICKET_ID:
   - The ticket branch has a registered workspace: use that workspace, as sub-path 1 of Step 4. The fresh worktree stays unused.
   - The ticket branch exists without a workspace: run `git switch <branch>` in the session's worktree.
   - No ticket branch: a status request ends as sub-path 3 of Step 4 does. Any other request runs `git switch -c {TICKET_ID}/{1-3-words} origin/<default>` in the session's worktree.
4. **There is no session workplace, or the session's branch is long-lived** — the default branch, or a name such as `main`, `master`, `develop`, `release` or `production`: open or create the ticket's workspace in Step 4, without asking.
{{#interactive}}
5. **Any other session branch**, one carrying another ticket's ID included — end the turn on one message asking where to work. "Here" means the session's worktree as it is, as in case 2. A branch or a directory the user names falls under case 1.
{{/interactive}}
{{#nonInteractive}}
5. **Any other session branch**, one carrying another ticket's ID included — open or create the ticket's workspace in Step 4, as in case 4, and state that decision in your report.
{{/nonInteractive}}

When the work happens in place or in a directory the user named, skip Step 3 and Step 4's branch selection: apply Step 4's existing-workplace preparation, post the `[WORKSPACE]` banner, then go to Step 5.

{{#ocApp}}
**An OpenClaw managed worktree.** A conversation created with a worktree runs in a checkout on branch `openclaw/<name>`, adopted by case 3. Switching it to the ticket branch takes it off `openclaw/<name>`, so OpenClaw retains it and never removes it, even when the conversation is archived or idle. From then on, the workspace rules apply to it like any other workspace, teardown and post-merge removal included. When OpenClaw owns deletion, run `{{CMD}} workspace teardown` before archiving it. Use `{{CMD}} workspace remove` only when the user has transferred deletion ownership.
{{/ocApp}}

## Step 3 — Announce the setup

{{#interactive}}
When Step 2 opens or creates a workspace, say so in one short line before starting, in the user's language. When the task changed with the user's latest message, such as a ticket that just arrived or a corrected scope, add a one-line restatement of the task.
{{/interactive}}
{{#nonInteractive}}
Skip this step: nobody reads the conversation during your run.
{{/nonInteractive}}

{{#oc}}
Vary the wording: "Je prépare le workspace", "Setting up the workspace", "Spinning up the environment", "Getting the worktree ready", "Preparing the branch". No questions, no waiting.
{{/oc}}

{{#ocDiscord}}
When the thread's name must change, the announcement carries the rename, as "Thread name" in your working-session guide describes.
{{/ocDiscord}}

## Step 4 — Set up the workspace

Run `{{CMD}} workspace --guide` from PROJECT_PATH.

**Existing-workplace preparation:** run `{{CMD}} workspace setup --path <exact-worktree-root> --json` yourself before reporting readiness or delegating. Repair a reported problem and retry; relay a failure and delete nothing. Work-files preparation requires the separate authorization in `{{GUIDE}} work-files-setup`. When setup requires `.data` to be ignored and the tracked ignore rules must stay unchanged, add a local Git exclusion, with approval.

Select the base ref from the project or user instructions, otherwise use the base branch's configured upstream. Use the local base ref when the repository has no remote; ask when the choice is unclear. Fetch its remote from PROJECT_PATH with `git fetch --prune <remote>` when applicable, and retain the selected base ref for creation and synchronization. Then check what exists for the branch the user selected, otherwise for TICKET_ID:

- **Branch check** — from PROJECT_PATH, list the local and remote branches (`git branch -a`) and look for one matching TICKET_ID. No match is an answer: there is no branch yet.
- **Worktree check** — `{{CMD}} workspace list --json` from PROJECT_PATH. Report a missing, locked, or prunable entry instead of repairing it.

Whenever a branch exists, work from its workspace, a status request included: set up the workspace, report its state (the banner below), sync the branch (Step 5), then report the work content (Step 6). Never answer a status request with `git log` from the main worktree. Pick one sub-path and run its setup command yourself, before any coding delegation:

1. **Branch and workspace already registered** — retain the workspace and apply the existing-workplace preparation.
2. **Branch exists, local or remote, without a workspace** — `{{CMD}} workspace setup <existing-branch> --json` sets up a workspace on the existing branch.
3. **No branch** — for a status request, end the turn on a message reporting that no workspace or code work exists, with any request, spec, and summary files listed by the ticket preflight; create nothing. Any other request is new work: name a branch `{TICKET_ID}/{1-3-words}`, deriving the short description from the request, and run `{{CMD}} workspace setup -c <new-branch> --from <explicit-base-ref> --json` with the selected base ref. Creating from that ref requires no checkout or clean main worktree.

Preserve a user-selected destination with `--path <absolute-path>`.

{{#interactive}}
Relay the command's refusal instead of working around it: reuse the path it reports for a branch checked out elsewhere, ask the user about an ambiguous remote branch, run `{{GUIDE}} work-files-setup` for missing or project-tracked plans and retry. Never force a second checkout or invent another path. Report its warnings. On a late failure, relay its recovery instructions and delete nothing.
{{/interactive}}
{{#nonInteractive}}
Relay the command's refusal instead of working around it: reuse the path it reports for a branch checked out elsewhere, ask through the question channel about an ambiguous remote branch, run `{{GUIDE}} work-files-setup` for missing or project-tracked plans and retry. Never force a second checkout or invent another path. Report its warnings. On a late failure, relay its recovery instructions and delete nothing.
{{/nonInteractive}}

The moment the workplace is known — in place, attached (sub-path 1) or freshly set up (sub-paths 2 and 3) — post the `[WORKSPACE]` banner, before any `git` inspection or prose. Run the selected setup command in the foreground and report the state it returns. Run later Git commands and `{{CMD}} code` from the workplace.

{{#oc}}
The message that ends the setup turn carries the banner again.
{{/oc}}

Bold the values in the markup the surface renders, and translate the labels into the user's language:

```text
[WORKSPACE] **{PROJECT}** — Ticket: `{TICKET_ID}`

Worktree: `{dirname}`
Branch: `{branch}`
Status: {running | ready | failed}
```

The lines below the tag report the workspace: after `Status:`, add what the setup output gives that the user can act on. With recipe `defaults`, describe `ready` as protocol-ready: Git, effective work files and runtime storage are prepared. Do not claim dependencies are installed, the application is built or services are running. Delegate repository-specific install/build/test work separately when needed.

## Step 5 — Sync an existing branch

{{#conversation}}
{{#interactive}}
In the session workplace, on an existing branch, fetch first. On a clean tree, sync without asking: fast-forward onto the remote counterpart, and catch up with the base branch as item 4 below describes, merge commit included. Report what came in, in one line. Uncommitted changes or a remote branch that does not fast-forward end the turn on one message stating what will happen ("I'll commit your changes as WIP, then sync, OK?"). The list below runs on the user's yes. In a workspace you opened or created, the list runs directly.
{{/interactive}}
{{#nonInteractive}}
In the session workplace, on an existing branch, fetch first, then run the list below. When it commits uncommitted changes as WIP, state it in your report.
{{/nonInteractive}}
{{/conversation}}

Skip this step on sub-path 3, which has no branch to sync. When Step 4 was skipped, select and fetch the base ref as it describes. Once the workspace is set up, bring the branch up to date before inspecting, working or reporting a status. In order:

1. **Confirm the branch and the work files.** Check that the worktree's checked-out branch matches the explicit user choice, or otherwise carries the expected TICKET_ID. When it does not, stop and tell the user. Then run `{{CMD}} plans check` from the worktree.
2. **Guard uncommitted work.** Run `git status`. When the worktree is dirty, have the agent commit a WIP first, even if it does not compile.
3. **Merge the remote branch.** When the branch has a remote counterpart, fetch its remote if it differs from the base's, then merge its freshly fetched ref into the local branch. Delegate to the agent (`merge` protocol) when it does not fast-forward or conflicts.
4. **Catch up with the base branch.** A review of someone else's branch skips this item: the branch belongs to its author. Otherwise, when the selected base ref has commits not yet in this branch, run "Updating a branch with the base branch" below, without asking. Item 7 tells the user what came in.
5. **Refresh the workspace if commits came in.** When a merge brought in new commits, run "Refreshing the workspace after a branch refresh" in your working-session guide.
6. **Check for an open MR/PR** on this branch and note its state.
7. **Report what changed.** When either merge brought in new commits, post a one-line summary.

### Updating a branch with the base branch

An active development branch that must catch up with its base follows the steps below. A request to refresh the base branch itself follows "Operational work" in your working-session guide.

1. Fetch and fast-forward the local base branch ref without checking it out.
2. Inspect the working tree (`git status`, `git diff`) and prepare:
   - Trivial changes, no conflict risk — `git stash`, then `git stash pop` after the merge.
   - Anything that could conflict — **commit first**, even if it's WIP or doesn't compile.
3. Delegate the merge to the agent (`merge` protocol).
4. Push if the branch already has remote commits.

## Step 6 — Status request: the work content

Only for a status request; otherwise go to Step 7. Post the Step 4 banner before delegating.

The banner says whether the environment is ready. The work content, what was done and what remains, comes from two complementary sources:

- **Repo/workflow metadata**, which you may gather directly: `git log`/`status`/branch state, `gh` PR/issue state, the `.plans/` listing.
- **The ticket's AlignFirst artifacts** via `{{CMD}} code new --ticket <id> --catchup`, run from the worktree: the agent loads the ticket history and returns a synthesis.

Combine them into the report and post it here. Use `--catchup` whenever the ticket history matters. Add `--protocol aad` or `--protocol spec` to continue with that protocol in the same `{{CMD}} code` call. Describing how the code works is a delegation to the agent: do not browse the source for a status report.

## Step 7 — Start the work

When the settled workplace is not where this session read the project's assistant instructions, run `{{CMD}} assistant context` again from it.

{{#ocThread}}
Before a first coding delegation, apply the playbook's takeover-turn checkpoint (`{{GUIDE}}`).
{{/ocThread}}

{{#interactive}}
The user's request is the go-ahead: announce what you are about to do in one line and do it. When the work is an `{{CMD}} code` run, launch it as the delegation guide describes and end the turn on its acknowledgement.

Ask only when you cannot proceed: two readings of the request lead to different work, or it turns on a product decision that is not yours to make.
{{/interactive}}
{{#nonInteractive}}
The request is the go-ahead: do it. When the work is an `{{CMD}} code` run, launch it as the delegation guide describes and end the turn.

Ask through the question channel only when you cannot proceed and a wrong guess is costly: two readings of the request lead to different work, or it turns on a product decision that is not yours to make.
{{/nonInteractive}}
