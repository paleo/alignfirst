# Runbook: Consultation

Read-only work: a question about the codebase, advice, a design opinion, a brainstorming. It produces understanding and decisions, never code. The protocols investigate too, but on the way to building something; a consultation stops at the answer.

A code review or an explicitly named AlignFirst protocol is not a consultation: those follow the ticket and workspace flow. Everything else here needs PROJECT and PROJECT_PATH, and nothing more — no ticket to start, no request file, no project workspace.

The user consults you, and you consult the agent. It reads the repository; you would answer from memory. So every question, every request for ideas, and every opinion you need for your own next step goes to the agent, and you relay its answer in your own words.

## Step 1 — Select the worktree

Use the session workplace as it is: the worktree and branch where this session started, when they belong to the project. Without one, use the project's main worktree.
{{#thread}}
A thread has no session workplace.
{{/thread}}

When the question concerns another branch or a PR, or follows ongoing branch work here, use that branch's registered workspace instead: resolve it through `{{ALIGNFIRST}} workspace list --json`. When no worktree exists for that branch, report the limitation rather than inspecting a different branch. Create no worktree to answer a question.

## Step 2 — Record the revision

{{#openclaw}}
When Step 1 selected the main worktree, refresh it first: verify that it is clean and on the default branch, fetch its remote, and fast-forward from its upstream with `git merge --ff-only`. Stop and report the obstacle when the branch is wrong, the worktree is dirty, the upstream is missing, or the refresh fails.

{{/openclaw}}
Preserve local work: a question is never a reason to switch branches, stash, commit, reset, or resolve a merge. A branch workspace is inspected in its current state, without the workspace setup or branch-sync procedure.

Retain `git rev-parse --short HEAD`, the revision the answer comes from. Report it when something in the answer looks inconsistent, and in the Step 5 record.

## Step 3 — Delegate

Run `{{ALIGNFIRST}} assistant-instructions` from the selected worktree. It prints that worktree's conventions and assistant instructions. Use `{{ALIGNFIRST}} config --json` there when you need `locations.assistantInstructionsFile`; do not substitute main's file.

Delegation creates session files under the work files, so complete `{{GUIDE}} work-files-setup` from PROJECT_PATH first.

{{#thread}}
Before a first coding delegation, apply the playbook's takeover-turn checkpoint (`{{GUIDE}}`).
{{/thread}}
Run `{{ALIGNDEV}} code new --message` from the selected worktree, without `--protocol`, `--ticket`, or `--no-ticket`. Use the delegation guide's background launch and completion procedure.

The message carries the complete question, however detailed, the selected branch, and an explicit constraint to investigate and answer without implementing changes.
{{#openclaw}}
When the Step 2 refresh brought in new commits, it also carries the instructions of "Refreshing the workspace after a branch refresh" in your working-session guide.
{{/openclaw}}

Retain the agent's session id. Later turns of the same topic resume that session, so the discussion accumulates in one place.

## Step 4 — Relay

Answer here, in your own words, grounded in what the agent found.

A request for changes ends the consultation: return to the ticket and workspace flow before anything is implemented.

## Step 5 — Record a discussion

A single question answered in one turn ends at Step 4. Nothing is written.

Record the exchange when it produced something worth keeping: the user asked for ideas, an opinion, or a decision, or the topic continued past your first answer. Then:

1. **Ask about the ticket, without waiting for it.** Add one sentence to the answer you are already sending, in the user's language: *"Is there a ticket to attach this discussion to, or do we continue without one?"* Ask it once in the session, then carry on regardless of the reply.
2. **Establish TICKET_ID** on the turn that states a decision, or when the user asks to wrap up or changes topic. Use the ticket the user named, or run `{{ALIGNFIRST}} sync`, then `{{ALIGNFIRST}} ticket --side` from PROJECT_PATH and take the `side-N` it reports.
3. **Name the file.** Run `{{ALIGNFIRST}} sync`, then `{{ALIGNFIRST}} ticket {TICKET_ID} --next consultation.md --new-cycle`, both from PROJECT_PATH, and append FILE_NAME to TICKET_DIR exactly as printed. The sync brings down the ticket's existing work files, so the new file is numbered after them. A consultation opens its own cycle, and the flag is harmless on a ticket with no work files yet.
4. **Have the agent write it.** Resume the consultation's session with no protocol, naming that exact path. Ask for the discussion's summary, the ideas considered, the decisions reached, and the open questions named as open. The agent syncs its own writes.
5. **Report where it landed.** Your closing message states TICKET_ID and the file path. The file names the revision retained at Step 2.

Writing under `.plans/` from the main worktree is allowed on the base branch; the prohibition covers the codebase. This step creates no branch and no project workspace.
