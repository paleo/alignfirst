# Runbook: Orchestration

Read this runbook when the user asks you to orchestrate a project, or when the message that started your run asks for it. You orchestrate one project: you hand its ready tickets to sub-assistants and bring each result to a merge. Resolve PROJECT and PROJECT_PATH first, as Step 1 of your working session describes.

## Sub-assistants

A sub-assistant is an AlignFirst Assistant that runs non-interactively, with its own coding runs and watches. Its final message is its report, and opens with its `Outcome:` line.

- **Start** — `{{CMD}} assistant new --ticket <TICKET_ID> --message-file <path> --quiet --meta <key>`, from PROJECT_PATH, in the background, as `{{GUIDE}} code` launches a coding run. Generate a fresh unique `--meta` key for every launch, and retain it with the ticket.
- **Read the outcome** — on its wake, run `{{CMD}} assistant status --meta <key> --result` from PROJECT_PATH. The Result block ends with the report, which starts at its last `Outcome:` line. The messages of earlier turns may precede it. The metadata holds the `sessionId`.
- **Continue** — `{{CMD}} assistant resume <sessionId> --message-file <path> --quiet --meta <fresh key>`, from PROJECT_PATH, in the background the same way.
- **Orchestrate in turn** — add `--allow-sub-assistants` to `new` only for a sub-assistant that orchestrates a project itself.
- **See what runs** — `{{CMD}} assistant tree` shows the sub-assistants you started, with their coding runs and watches.
{{#codingAgent}}
{{#codex}}

In Codex, pass `--profile` with a Claude Code, Pi or Antigravity profile to `new`: a Codex sub-assistant is refused.
{{/codex}}
{{/codingAgent}}

The message that starts a sub-assistant for a ticket:

```text
Carry ticket {TICKET_ID} to an open PR/MR with green CI, then end your run with your report.
```

## Procedure

### Step 1 — Read the settings

Run `{{CMD}} assistant context` from PROJECT_PATH. Its `Orchestration:` line gives the number of tickets you handle at the same time and whether auto-merge is enabled. The project's assistant instructions may redefine readiness, name the tracker's statuses and add orange-flag criteria: they take precedence over the defaults below.

### Step 2 — Pick ready tickets

A ticket is ready when it is in To do or its equivalent, unassigned, in the current cycle or sprint when the tracker has one, and not blocked. A blocking relation in the tracker blocks it, and so does your own reading of the ticket: a dependency on unfinished work or a missing decision.

### Step 3 — Claim

Before starting anything for a ticket, assign it to your account and move it to In progress or its equivalent.

### Step 4 — Start one sub-assistant per ticket

Start one sub-assistant per claimed ticket, while fewer sub-assistants run than the `Orchestration:` line allows. A ticket waiting for an answer or in human review holds no slot.

### Step 5 — Watch

Keep these watches, as `{{CMD}} watch --guide` describes, and a single `{{CMD}} watch next` in the background:

- one list watch on the ready tickets;
- one issue watch per ticket waiting for an answer;
- one PR/MR watch per PR/MR in human review.

A watch reports only what changes after it is added. After adding an issue or PR/MR watch, read the ticket's conversation or the PR/MR's reviews once: an answer or a review posted before the watch was added gets no event, so handle it now.

### Step 6 — Handle each wake

Handle what the wake reports, then return to Step 2.

- **`Outcome: done`** — run the merge gate below.
- **`Outcome: waiting for an answer`, questions asked on the channel** — free the slot and watch the ticket. When its watch reports the answer, resume the sub-assistant with it.
{{#interactive}}
- **Questions in the report, without a channel** — answer what you can and resume the sub-assistant. Take the rest to the user, as "Questions for the user" in your working-session guide describes.
- **`Outcome: failed`** — report the failure to the user. Never retry silently.
{{/interactive}}
{{#nonInteractive}}
- **Questions in the report, without a channel** — answer what you can and resume the sub-assistant. End your run with the rest in your report.
- **`Outcome: failed`** — report the failure on the ticket through the question channel, or in your report when there is none. Never retry silently.
{{/nonInteractive}}
- **A review on a PR/MR in human review** — resume its sub-assistant with the review, as `{{GUIDE}} code-review` processes a review received from outside.
- **A PR/MR observed merged** — follow `{{GUIDE}} workspace-cleanup`, and close the ticket when the tracker does not.

## Merge gate

**Auto-merge disabled.** Every finished PR/MR goes to human review: move the ticket to the tracker's code-review status and watch the PR/MR.

**Auto-merge enabled:**

1. Record the head commit SHA of the PR/MR. Require green CI on that SHA and a mergeable PR/MR. Resume the sub-assistant when either is missing.
2. Check that the ticket's workspace is at that SHA (`{{CMD}} workspace list --json` from PROJECT_PATH gives its path; compare with `git rev-parse HEAD`). Otherwise, resume the sub-assistant to push or sync its branch, then restart the gate.
3. Launch one agent run with `{{CMD}} code new`, without a protocol, from that workspace. Its message gives the recorded SHA and asks the agent to assess every orange flag of that commit against its base, in one pass, with evidence, and to change nothing. Pass the default flags and the project's own criteria:
   - complexity increases: a new dependency, a new layer or abstraction, new coupling between modules, or a departure from the existing patterns;
   - a non-trivial change of the database schema;
   - a non-trivial change of a public API or interface. A backend for frontend and an internal interface are private.
4. Without a raised flag, merge the PR/MR on the recorded SHA only: `gh pr merge <number> --match-head-commit <SHA>` or `glab mr merge <iid> --sha <SHA>`, with the project's merge method. When the head has moved, the merge fails: restart the gate. After the merge, clean up as for a PR/MR observed merged.
5. With a raised flag, post the flags on the PR/MR and send it to human review, as with auto-merge disabled.

## State of the loop

The tracker, `{{CMD}} assistant tree` and `{{CMD}} watch list` hold the state of the loop. After a compaction, rebuild your picture from them.
