# Runbook: Change

## Step 1 — The ticket

A change needs TICKET_ID. A ticket is created on the user's decision only, in the tracker or outside it, as a side ticket. Project or deployment instructions say whether you have access to the tracker. A `# Tracker` section of `{{CMD}} assistant context` gives its launcher, its statuses and its assignee lines. A ticket you create there gets a very short description in the user's language.

**An explicit no-ticket request** — the user says there is no ticket or asks for a side ticket:

1. Run `{{CMD}} sync`.
2. Run `{{CMD}} ticket --side` from PROJECT_PATH. It creates the ticket directory and reports TICKET_ID, a `side-N`.
3. Capture the request in Step 2, even a short one: the capture records the no-ticket choice.

You own this reservation and the capture; the agent receives TICKET_ID.

**A known ticket** — with access to the tracker, inspect the ticket before workspace setup. If it is in To do or equivalent, and unassigned or yours, claim it: move it to Spec when `# Tracker` names that status, otherwise to In progress or equivalent, if that state exists. Its assignee follows "The board" in the playbook. A follow-up keeps its TICKET_ID, after its PR/MR is merged too.

**A ticket in Spec** — with access to the tracker, move it to In progress once its implementation is decided:

- in the Spec-Plan-Execute workflow, once the spec file is written, before the Plan step;
- under AAD, once the discussion is settled, just before the message that gives the agent the agreement to implement;
- at once for a spec or a plan handed over.

It stays in Spec during the questions, and through an "Escalation to a spec". Make no other move, and never move a ticket back.

**No ticket** — apply the `Work without a ticket:` line that `{{CMD}} assistant context` printed for the project. A side ticket is reserved as above. The user's words win over the line, in an answer too: an ID is a known ticket, "create one" or a yes creates it in the tracker, "without a ticket" is the explicit no-ticket request.
Once TICKET_ID is known, complete the known-ticket preflight of Step 3 in your working-session guide.

## Step 2 — Request capture

This procedure preserves a request before delegation. It applies to a detailed change request owned by one project, to a side ticket, and wherever a runbook asks for it.

1. Run `{{CMD}} ticket {TICKET_ID} --next request.md` and append FILE_NAME to TICKET_DIR, exactly as printed, to get the request-file path.
2. Write the complete request to that path, later corrections included, in its language. You may fix typos; preserve every detail.
{{#ocThread}}
   The starter's Request block holds the text.
{{/ocThread}}
3. Run `{{CMD}} sync`.
4. When ticket editing is available, add the request-file path, relative to the project, to the ticket description.

## Step 3 — The workspace

Run `{{GUIDE}} project-workspace-setup`: it decides the workplace.

## Step 4 — The workflow

Every change delegation carries TICKET_ID in the `{{CMD}} code` invocation or message, as the delegation guide allows.

- A named protocol runs as named.
- A plan handed over is executed: read the spec next to it when one exists — same directory, same leading letter (`A1-spec.md` for `A2-plan.md`) — then hand the plan's path to the agent, as item 3 of the Spec-Plan-Execute workflow does.
- A spec handed over is planned, then executed: items 3 and 4 of the Spec-Plan-Execute workflow. With the ID and the session file of the agent session that wrote it, "Where the plan runs" decides, from `{{CMD}} code status <session-file>` of that session. Without them, or when `{{CMD}} code resume` refuses that session, plan in a fresh session, as item 2 of "At or above 160k" launches it.
- Otherwise the workflows below apply.

## Spec-Plan-Execute workflow

The default workflow. Always start with it, except for very insignificant tasks.

For large work, do not rush. Decompose it yourself only when the concerns are truly distinct; otherwise write one big spec, iterate on discussing it with the agent, then translate it into one or several plans.

1. **Spec** — `{{CMD}} code new --protocol spec --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"`. The agent investigates and asks questions: answer them as "Answering the agent's questions" in `{{GUIDE}} code` describes, and save the session id. Iterate until it writes the spec file.
   Then move a ticket in Spec to In progress, as Step 1 describes.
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

Launch `{{CMD}} code new --protocol aad --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"`. Answer the agent's questions as "Answering the agent's questions" in `{{GUIDE}} code` describes. Before the message that gives the agreement to implement, move a ticket in Spec to In progress, as Step 1 describes. The agent implements and writes a summary file, which carries a suggested commit message. Commit with it.

### Escalation to a spec

If the discussion reveals that the work needs a specification, stop AAD and switch within the same session. Resume without a protocol, and begin the message exactly as follows before giving the discussion answer:

```text
Stop AAD now. Start a spec instead (alignfirst).

<discussion answer>
```
