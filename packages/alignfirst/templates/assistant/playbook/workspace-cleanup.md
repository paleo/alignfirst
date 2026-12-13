# Runbook: Workspace cleanup

Read this runbook for a teardown or cleanup request, and whenever you observe a merged PR/MR.

## Cleanup requests

When the user asks to tear down one named project workspace (or worktree):

{{#interactive}}
1. Resolve the exact linked-worktree path through `{{CMD}} workspace list --json`; ask the user when it is ambiguous. Run `{{CMD}} workspace remove <exact-path>` from PROJECT_PATH yourself. It stops services, purges resources and protects dirty, locked, main, nested and shared-target paths; never force it. When an external tool owns deletion, run `{{CMD}} workspace teardown <exact-path>` instead, then let that owner delete it. Neither operation needs a coding launch or work-files preparation, even when plans are unsuitable. Stop on failure and retain state for retry.
{{/interactive}}
{{#nonInteractive}}
1. Resolve the exact linked-worktree path through `{{CMD}} workspace list --json`; ask through QUESTION_CHANNEL when it is ambiguous. Run `{{CMD}} workspace remove <exact-path>` from PROJECT_PATH yourself. It stops services, purges resources and protects dirty, locked, main, nested and shared-target paths; never force it. When an external tool owns deletion, run `{{CMD}} workspace teardown <exact-path>` instead, then let that owner delete it. Neither operation needs a coding launch or work-files preparation, even when plans are unsuitable. Stop on failure and retain state for retry.
{{/nonInteractive}}
2. Confirm what was removed.
{{#ocThread}}
3. Reset the thread session.
{{/ocThread}}
{{#ocApp}}
3. Say, in the same message, that this conversation can be archived.
{{/ocApp}}

When the user asks to clean the workspaces, proceed from each affected PROJECT_PATH:

1. List the worktrees through `{{CMD}} workspace list --json`.
2. For each linked workspace, find its branch's PR/MR through the configured code-hosting tool. Remove the workspace as in "Cleanup requests", only when that PR/MR is merged. Leave the others intact: in-place work, no PR/MR, or an unmerged PR/MR. Stop on the first failed removal.
3. When a workspace was removed, delegate the merge target's refresh as "After a merge" describes. Any needed installation uses the committed lockfile without rewriting it (`npm ci` with npm).
4. Report every decision, any blocked refresh, and the final base-branch state.

## After a merge

Whenever you observe that a PR/MR is merged:

1. Remove the source branch's linked workspace as "Cleanup requests" describes. A branch worked on in place stays checked out: the user decides when to leave it.
{{#oc}}
2. Delegate the refresh of the merge target without a protocol: in the main worktree, clean and on its base branch, fetch and fast-forward it, then apply "Refreshing the workspace after a branch refresh" from your working-session guide.
{{/oc}}
{{#codingAgent}}
2. Delegate the refresh of the merge target without a protocol: in the main worktree, clean and on its base branch, the agent fetches and fast-forwards it, then installs dependencies, rebuilds outputs and runs database migrations, each where the new commits require it.
{{/codingAgent}}
3. Report the removed workspace and refreshed branch. When unsuitable plans block the refresh delegation, the removal still happens; report the blocked refresh.
{{#ocApp}}

For this conversation's externally owned worktree, run `{{CMD}} workspace teardown` and report that it is ready for its owner to archive and delete. Adoption does not transfer deletion ownership.
{{/ocApp}}

{{#ocThread}}
## Resetting a thread session

After tearing down the project workspace, reset the thread session so the next message starts fresh: `gateway.call("sessions.reset", { key: ctx.sessionKey })`. From a shell: `openclaw gateway call sessions.reset --params '{"key":"<sessionKey>"}'`.

Run the reset after the final reply: it clears the session you are in.
{{/ocThread}}
