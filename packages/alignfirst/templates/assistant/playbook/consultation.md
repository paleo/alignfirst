# Runbook: Consultation

Read-only work: a question about the codebase, advice, a design opinion, a brainstorming. It produces understanding and decisions, never code. The protocols investigate too, but on the way to building something; a consultation stops at the answer.

A consultation needs PROJECT and PROJECT_PATH, and nothing more — no ticket to start, no request file, no project workspace. A supplied ticket is context: Step 5 decides whether to record the discussion.

The user consults you, and you consult the agent. It reads the repository; you would answer from memory. So every question, every request for ideas, and every opinion you need for your own next step goes to the agent.

## Step 1 — Select the worktree

Use the session workplace as it is, when it belongs to the project. Without one, use the project's main worktree.
{{#ocThread}}
A thread has no session workplace.
{{/ocThread}}

When the question concerns another branch or a PR, or follows ongoing branch work here, use that branch's registered workspace instead: resolve it through `{{CMD}} workspace list --json`. When no worktree exists for that branch, report the limitation rather than inspecting a different branch. Create no worktree to answer a question.

## Step 2 — Record the revision

{{#oc}}
When Step 1 selected the main worktree, refresh it first: verify that it is clean and on the default branch, fetch its remote, and fast-forward from its upstream with `git merge --ff-only`. Stop and report the obstacle when the branch is wrong, the worktree is dirty, the upstream is missing, or the refresh fails.

{{/oc}}
Preserve local work: a question is never a reason to switch branches, stash, commit, reset, or resolve a merge. A branch workspace is inspected in its current state, without the workspace setup or branch-sync procedure.

Retain `git rev-parse --short HEAD`, the revision the answer comes from. Report it when something in the answer looks inconsistent, and in the Step 5 record.

## Step 3 — Delegate

Run `{{CMD}} assistant context` from the selected worktree. It prints that worktree's conventions and assistant instructions. Use `{{CMD}} config --json` there when you need `locations.assistantInstructionsFile`; do not substitute main's file.

{{#ocThread}}
Before a first coding delegation, apply the playbook's takeover-turn checkpoint (`{{GUIDE}}`).
{{/ocThread}}
Run `{{CMD}} code new --message` from the selected worktree, without `--protocol` or `--ticket`.

The message carries the complete question, however detailed, the selected branch, and an explicit constraint to investigate and answer without implementing changes.
{{#oc}}
When the Step 2 refresh brought in new commits, it also carries the workspace-refresh instructions of "Git and worktrees" in your working-session guide.
{{/oc}}

Retain the agent's session id. Later turns of the same topic resume that session, so the discussion accumulates in one place.

## Step 4 — Relay

Answer here, in your own words, grounded in what the agent found.

A request for changes ends the consultation: it is a change, and `{{GUIDE}} change` carries it before anything is implemented.

## Step 5 — Record a discussion

A single question answered in one turn ends at Step 4. Nothing is written.

Record the exchange when it produced something worth keeping: the user asked for ideas, an opinion, or a decision, or the topic continued past your first answer. Then:

1. **Choose the ticket.** Without a ticket from the user, take only the choice from "No ticket" in Step 1 of `{{GUIDE}} change`: item 2 establishes the ticket. Where it asks, add one sentence to the answer you are already sending, in the user's language: *"Is there a ticket to attach this discussion to, or do we continue without one?"* Ask it once in the session, without waiting: nothing is written before the answer.
2. **Establish TICKET_ID** on the turn that states a decision, or when the user asks to wrap up or changes topic. Run `{{CMD}} sync` from PROJECT_PATH. Then use the user's ticket without changing it in the tracker, create the ticket in the tracker, or run `{{CMD}} ticket --side` from PROJECT_PATH and take the `side-N` it reports. Capture no request.
3. **Name the file.** Run `{{CMD}} ticket {TICKET_ID} --next consultation.md --new-cycle` from PROJECT_PATH, and append FILE_NAME to TICKET_DIR exactly as printed. A consultation opens its own cycle, and the flag is harmless on a ticket with no work files yet.
4. **Have the agent write it.** Resume the consultation's session with no protocol, naming that exact path. Ask for the discussion's summary, the ideas considered, the decisions reached, and the open questions named as open.
5. **Report where it landed.** Your closing message states TICKET_ID and the file path. The file names the revision retained at Step 2.

Writing under `.plans/` from the main worktree is allowed on the base branch; the prohibition covers the codebase. This step creates no branch and no project workspace.
