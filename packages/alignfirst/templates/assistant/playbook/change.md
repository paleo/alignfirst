# Runbook: Change

For a request that changes code: a change the user asks for, a named `spec`, `plan` or `aad`, and a ticket, a spec or a plan handed over.

## Step 1 — The ticket

A change needs TICKET_ID.

**Explicit no-ticket work** — a new change where the user says there is no ticket or asks for a side ticket. Complete `{{GUIDE}} work-files-setup` from PROJECT_PATH, then:

1. Run `{{CMD}} sync`, so identifier selection sees the current shared task set.
2. Run `{{CMD}} ticket --side` from PROJECT_PATH. It creates the ticket directory, and TICKET_ID is the `side-N` it reports.
3. Capture the request in Step 2, even a short one. The capture records the explicit no-ticket choice.

You own this reservation and the capture; the agent receives TICKET_ID. Do not use `{{CMD}} code new --no-ticket`: TICKET_ID must exist before delegation, for the request file and the workspace.

**An existing ticket** — when a configured account gives you access to its platform, inspect the ticket before workspace setup. If its state is To do or equivalent and it is unassigned or assigned to your account, assign it to your account and move it to In progress or equivalent when that state exists.

## Step 2 — Request capture

This procedure preserves a request before delegation. It applies to a detailed change request owned by one project, to a side ticket, and wherever a runbook asks for it.

{{#interactive}}
1. Establish TICKET_ID when it is not known yet. For a detailed change request, create a ticket with a very short description in the user's language when the project's or deployment's instructions provide ticket-system access; otherwise ask the user for the ticket ID.
{{/interactive}}
{{#nonInteractive}}
1. Establish TICKET_ID when it is not known yet. For a detailed change request, create a ticket with a very short description in the request's language when the project's or deployment's instructions provide ticket-system access; otherwise ask in your report for the ticket ID.
{{/nonInteractive}}
2. When this procedure established TICKET_ID, complete the known-ticket preflight of Step 3 in your working-session guide.
3. Run `{{CMD}} ticket {TICKET_ID} --next request.md` and append FILE_NAME to TICKET_DIR, exactly as printed, to get the request-file path.
4. Write the complete request to that path, later corrections included, in its language. You may fix typos; preserve every detail.
{{#ocThread}}
   The starter's Request block holds the text.
{{/ocThread}}
5. Run `{{CMD}} sync`.
6. When ticket editing is available, add the request-file path, relative to the project, to the ticket description.

## Step 3 — The workspace

Run `{{GUIDE}} project-workspace-setup`, read it fully, and complete it before any other action, `git log` and codebase inspection included. It decides the workplace and posts the `[WORKSPACE]` banner.

## Step 4 — The workflow

Every change delegation carries TICKET_ID in the `{{CMD}} code` invocation or message, as the delegation guide allows.

- A named protocol runs as named.
- A plan handed over is executed: read the spec next to it when one exists — same directory, same leading letter (`A1-spec.md` for `A2-plan.md`) — then hand the plan's path to the agent, as item 3 of the Spec-Plan-Execute workflow does.
- A spec handed over is planned, then executed: items 2 to 4 of the same workflow.
- Otherwise the workflows below apply.

## Spec-Plan-Execute workflow

The default workflow. Always start with it, except for very insignificant tasks.

For large work, do not rush. Decompose it yourself only when the concerns are truly distinct; otherwise write one big spec, iterate on discussing it with the agent, then translate it into one or several plans.

1. **Spec** — `{{CMD}} code new --protocol spec --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"`. The agent investigates and asks questions; save the session id. Iterate until it writes the spec file.
2. **Plan** — the spec run's context decides where planning happens. Read `contextTokens` from `{{CMD}} code status`, then follow "Where the plan runs" below.
3. **Execute** — `{{CMD}} code new --message "Execute the plan: \`.plans/AB-123/A2-plan.md\`"`. The agent implements and writes a summary file.
   For a main plan, end the message with *"Commit at each step."* This sentence belongs to the launch of the implementing session, never to a plan launch.
4. **Commit** — use the suggested commit message from the spec file. After a main plan, the commits already exist; only commit what the run left uncommitted.

Run the chain end to end. The plan is a step of the implementation, not a checkpoint for your user to clear: the moment it's written, launch the execution and tell your user in one line that it started.

### Where the plan runs

Planning in the spec's own session is cheaper: the agent already holds the investigation. That advantage ends once the session fills up, because the spec discussion competes with the planning work for the same context window. `contextTokens` in the `{{CMD}} code status` output is the measure; the threshold is **160k**.

Read `contextCompacted` first. When it is `true`, the agent compacted the conversation: the investigation now survives only as a summary, so the advantage of staying is already gone. Plan in a fresh session whatever `contextTokens` says. Treat an empty `contextTokens` the same way — `contextTokensError` says why the figure is missing, and an unknown occupancy is not a reason to gamble on staying.

**Below 160k — plan in the spec session.** Send the protocol with no message: `{{CMD}} code resume <sessionId> --protocol plan`.

**At or above 160k — make the spec stand alone, then plan in a fresh session.** The next session reads the spec file and nothing else, so the spec must carry every decision the discussion settled.

1. Ask for that first, in the session that holds the discussion: `{{CMD}} code resume <sessionId> --message "Ensure this spec is self-sufficient: another session will write the plans from it."`
2. Then start the planning session, naming the spec so the agent does not have to guess among the ticket's files: `{{CMD}} code new --protocol plan --ticket AB-123 --message "Spec: \`.plans/AB-123/A1-spec.md\`"`

Either way the agent writes the plan file, or several sub-plans and a main plan for large work.

## Light workflow (AAD)

For one-shot changes or follow-up adjustments right after executing a plan. The agent investigates, discusses, then implements in one session.

Launch `{{CMD}} code new --protocol aad --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"`. Answer the agent's questions as in the Spec step above. The agent implements and writes a summary file, which carries a suggested commit message. Commit with it.

### Escalation to a spec

If the discussion reveals that the work needs a specification, stop AAD and switch within the same session. Resume without a protocol, and begin the message exactly as follows before giving the discussion answer:

```text
Stop AAD now. Start a spec instead (alignfirst).

<discussion answer>
```
