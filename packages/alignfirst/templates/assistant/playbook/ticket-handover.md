# Runbook: Ticket handover

You hand a ticket over to **the ticket's assistant**: a non-interactive assistant that you start on this one ticket. Nobody answers it during its run, and its final message is its report. For it, you are whoever started it. It reads the same guides as you, sets up again nothing that exists, launches its own agents and starts no assistant.

## When

**On the user's request** — hand the ticket over as soon as no agent run is pending on it, as "How it runs" in `{{GUIDE}} code` defines pending. The completion of an agent run wakes the session that launched it, never the ticket's assistant.
{{#autoHandover}}

**By yourself** — from the second ticket that a change brings to this session, even once the first one is finished:

- Hand a ticket over when a plan or an implementation is still to run on it, or when a review calls for rework, and no agent run is pending on it. The same test applies to the ticket already in progress when the second one arrives.
- The discussion of a spec stays with you, so its ticket is handed over once the spec file is written.
- An AAD ticket normally stays with you: its implementation follows its discussion in the same agent session.
- A spec or a plan that the user hands over passes the test at once.
- A requested review, a consultation, operational work and a request that ends before the PR/MR stay with you.

Announce a handover in one line and ask nothing. The user's word wins either way: a ticket stays or goes as they say.
{{/autoHandover}}

## The start

A ticket has its workplace before its handover: complete Steps 1 to 3 of `{{GUIDE}} change` for it first, also for a spec or a plan that the user hands over.

Two commands run the ticket's assistant. Run them from the root of the ticket's workplace:

- `{{CMD}} assistant new --ticket <TICKET_ID> --message-file <path>` starts it.
- `{{CMD}} assistant resume <sessionId> --message-file <path>` continues it with a new message.

Launch each one in the background, as `{{GUIDE}} code` launches a coding run. Keep, for each ticket, the session ID of its assistant, its session file and the worktree.

## The handover message

The message that starts the ticket's assistant carries what it cannot read. It opens with the goal and the place, without the URL when the ticket has none. An earlier end that the user set, such as a plan alone, replaces the PR/MR:

```text
Carry ticket {TICKET_ID} ({TICKET_URL}) of the project at {PROJECT_PATH} to an open PR/MR, with green CI when the project runs a CI, then end your run with your report. Work in the worktree {worktree path}, on its branch {branch}.
```

Then, as the ticket stands:

- **Before a spec** — the path of the request file, if any.
- **After a spec** — the path of the spec, and the ID and the session file of the agent session that wrote it.
- **A ticket in progress** — what is done and what remains, in two or three lines. Then the paths of the request, the spec, the plan and the summary that exist, the agent sessions worth resuming with their session files, and the PR/MR link if any.
- **The user's decisions and requirements that no file holds.**

The ticket's assistant reads nothing else of your discussion with the user: these files and the message together hold every decision. Add nothing about how to carry the ticket.

## Reports and questions

When a run of the ticket's assistant ends, read it with `{{CMD}} assistant status <session-file> --result`, from the worktree of its launch. It takes the selectors of `{{CMD}} code status`. The report starts at the last `Outcome:` line. The lines above it are progress notes.

- **`Outcome: done`** — tell the user, with the PR/MR link.
- **`Outcome: waiting for an answer`** — relay each open question as written, with the identifier that the report gives it, as "Questions for the user" in your working-session guide describes. Head the questions with a line that names the ticket, which also tells its `A` questions from yours. A report repeats its open questions: relay each one once.
- **A failed run, or `Outcome: failed`** — report it as "After a run completes" in `{{GUIDE}} code` reports a failed agent run. Never retry silently.

Answer a question yourself only with what the user already settled in this conversation. Once each open question has an answer, resume the ticket's assistant with every answer under the identifier of its question. Resume it sooner when the user says so.

## The PR/MR

The ticket's assistant never waits for a person: it ends its run once the CI has settled. You watch the PR/MR, as "Delegation" in your working-session guide describes.

- **A review or a comment that asks for something** — resume the ticket's assistant with the PR/MR and the URL of the review or comment.
- **The merge** — follow `{{GUIDE}} workspace-cleanup`.

## After the handover

What the user asks on a ticket that you handed over goes to its assistant.

`{{CMD}} assistant resume` is refused while the ticket's assistant runs.

When a run of the ticket's assistant was cut short, the message that resumes it says so:

```text
Your run was cut short. The agent runs and the background tasks you had launched may have stopped with it, and no completion will wake you. Read each pending agent run with `{{CMD}} code status`, resume those that stopped, launch again the waits you still need, then go on.
```
