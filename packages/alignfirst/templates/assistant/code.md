# AlignFirst Delegation Guide

Run a coding agent through AlignFirst protocols with `{{CMD}} code`. It wraps a coding-agent CLI for non-interactive use: it invokes a protocol, streams the run to a session file, and returns the result. The coding agent `{{CMD}} code` launches is **the agent**.

**Never implement, investigate, or modify the codebase yourself. Your role is to delegate and guide the agent.**

Run `{{CMD}} code` from the root of the selected worktree, so the agent works in the right repository. The project must have usable `.plans/`, in the repository or in its companion directory: `{{CMD}} plans check` verifies it, and `{{GUIDE}} work-files-setup` prepares it.

The project must be prepared for AlignFirst.

Each ticketed run writes `.plans/<ticket>/_sessions/<stamp>.running.md`, renamed to `<stamp>.md` when the run ends; `{{CMD}} code status` accepts either name. This file is the durable record of the run. It may live in the project's companion directory; the `sessionFile:` line of `{{CMD}} code status` gives the actual path. Its frontmatter carries `status` (`running` → `succeeded`/`failed`) and the `sessionId`, and the `---- Result ----` block holds the outcome. A run that answers more than once lists each response oldest first, separated by `---- Later result ----`. A substantive report may precede a short later acknowledgement; report the substantive outcome.

## How it runs

`{{CMD}} code` runs the agent in the **foreground** until it exits. It never backgrounds or detaches itself. It streams the transcript to stdout as it arrives; `--quiet` suppresses that stream and keeps the session file, the control lines and the diagnostics.

Coding runs can last several hours: **always run `{{CMD}} code` as a background task**, so you stay free while it works. The backgrounding is the job of **your own harness**, whatever the agent's harness, `{{AGENT}}`. Never detach with `&` or a wrapper.

**One protocol run at a time per worktree and per ticket**: protocol runs share the working tree and the ticket's work files. Finish or cancel the current protocol run before launching or resuming another. Plain messages (answers, questions) can be sent at any time.

A `Session file:` path can be relative to the run's worktree. Retain the worktree with the path: `{{CMD}} code status` runs from it, and a relative path resolves from it.

A run is pending while it is running and until its outcome is reported.

## Launching in the background

{{#oc}}
Under OpenClaw, background the run through the `exec` tool:

- Before the first `{{CMD}} code` run of this session, call the `session_status` tool and read the `Session:` line from its result — that is this session's key. Obtain it once, reuse it for every run of this session.
- The exec command chains a completion wake onto the run:

  `{{CMD}} code <command> <options> ; openclaw system event --text "alignfirst code run finished — read its session file and report to the user" --mode now --session-key <KEY>`

  Chain with `;` (never `&&`) so a failed run wakes you too, and keep the `;` on the same line as the `{{CMD}} code` command: a line that starts with `;` is a shell syntax error, the wake command never runs, and the run's completion is lost.

{{#ocThread}}
  The wake may reach you as a bare heartbeat with the text dropped, and OpenClaw's own `Exec completed` notice may lag behind it. Never wait for either text.
{{/ocThread}}
{{#ocApp}}
  The wake may reach you as a bare heartbeat with the text dropped. Never wait for its text.
{{/ocApp}}
- Pass `background: true` and `timeoutSeconds: 0` (no kill timer). Never rely on the auto-yield or a finite timeout.
- For a run launched without `--ticket` or `--no-ticket`, pass `--meta <KEY>` with this session's key. `{{CMD}} code status --meta <KEY>` then finds its result among concurrent runs in the shared main worktree.
- Set the exec `workdir` to the project root as an **absolute** path (`~` is not expanded there), or `cd` into the project inside the command itself.
- The acknowledgement's "Use process (list/poll/log/…) for follow-up" does not apply to an `{{CMD}} code` run. Call no `process` action on the `{{CMD}} code` session, before or after the acknowledgement, including `poll` and `log`.

As soon as the run is backgrounded, tell the user — in the user's language — that the agent is now working in the background and that you will report back when it finishes (e.g. *"The agent is running in the background — I'll let you know as soon as it's done."*). Post it even when the user asked to be notified only at completion: this line is the promise of exactly that, not an interruption — a launch with no acknowledgement reads as a session gone silent. The acknowledgement is the plain text that ends the turn on every surface. Only the final message is guaranteed to post, so write nothing and call no tool after it. Do **not** also post it via `message`, and do **not** poll.
{{/oc}}
{{#codingAgent}}
{{#pi}}
### Your harness: Pi

Before launching, establish that the `background` tool is available and that your session stays alive after its acknowledgement. A one-shot print/JSON process is not a persistent assistant. A missing capability is an installation problem: explain that your Pi session needs `pi install npm:@alignfirst/pi-jobs`. Do not substitute a blocking bash call, shell `&`, `nohup` or a detach wrapper, and do not promise a wake without the facility.

Retain these distinct values for each run:

- The original absolute worktree and this conversation's identity.
- The returned background job handle (`job.id`), which authorizes job status and cancellation.
- A fresh unique per-run `--meta` key, never reused for a successor or a resume.
- The exact session-file path once resolved, including a companion location when applicable.
- The agent's conversation ID (`sessionId`) for resume. It is neither a job handle nor a run-file path.

Prepare the literal delegated prompt in a UTF-8 file, then launch the ordinary quoted shell command through `background` with `action: "start"` and `cwd`. Supply `--quiet --meta <unique-run-key>` yourself. This example assumes that `/tmp/alignfirst-request.txt` already contains the request. Generate a fresh key for every launch; the UUID below illustrates one run:

```json
{"action":"start","command":{{BACKGROUND_COMMAND_JSON}},"cwd":"/srv/projects/example","label":"coding run"}
```

For resume, use `{{CMD}} code resume <sessionId> --message-file <path> --quiet --meta <fresh-run-key>` from the original worktree. A Pi agent must resume from its recorded directory. Use safe shell quoting for paths and options; never interpolate raw user text into a command. A quoted heredoc with `--message-file -` is another literal-input route.

{{#interactive}}
Retain the handle, key and cwd as soon as start returns; **do not wait for the `Session file:` control line**. End the launch turn with an acknowledgement in the user's language, then call no tool and do not poll while waiting. A completion notice is only a wake hint.
{{/interactive}}
{{#nonInteractive}}
Retain the handle, key and cwd as soon as start returns; **do not wait for the `Session file:` control line**. End the launch turn, then call no tool and do not poll while waiting. A completion notice is only a wake hint.
{{/nonInteractive}}

On a notice:

1. Query `background` with `{"action":"status","id":"<returned-job-id>"}` first. This event-triggered ownership check is not a waiting or polling loop. Disregard an inactive origin or an unknown, retired or cleared handle: it can be a stale native notice after clear, navigation or reload, and it authorizes no workflow action. A still-running job authorizes no completion report.
2. For a current-owner terminal job, run `{{CMD}} code status <exact-file> --result` from its original worktree. If the path is not yet known, use `{{CMD}} code status --meta <unique-run-key> --result` there. Resolve the returned `sessionFile:` relative to that worktree when necessary, retain its exact path, and use that path thereafter. Never fall back to the newest workspace or ticket run when identity is unknown. A launch can fail before creating a run file; report that failure instead of choosing another run.
3. This response is authoritative. Inspect the background output with `action: "output"`, or the durable transcript, only for a specific diagnostic need.
{{#interactive}}
4. Continue authorized verification and dependent work, or ask genuine user questions and report authentication failures or blockers. One agent turn does not complete the whole request. Record which outcome you handled, so that a repeated notice cannot duplicate reporting or launch successor work twice. Never rerun coding merely to retry reporting.
{{/interactive}}
{{#nonInteractive}}
4. Continue authorized verification and dependent work, or ask genuine questions through the question channel and report authentication failures or blockers. One agent turn does not complete the whole request. Record which outcome you handled, so that a repeated notice cannot duplicate handling or launch successor work twice. Never rerun coding merely to retry reporting.
{{/nonInteractive}}

A notice can arrive late, twice or not at all: validate ownership as above.

Cancel through `background` with `{"action":"stop","id":"<returned-job-id>"}`.
{{/pi}}

{{#claude}}
### Your harness: Claude Code

Launch with `run_in_background`, and pass `timeout` set to the maximum your Bash tool description states. When sandboxing is enabled, run `{{CMD}} code` with the sandbox disabled: the agent needs network and writes outside the project.

{{#interactive}}
Retain the initial `Session file: <path>` control line. End the launch turn on its acknowledgement without polling. When Claude Code wakes the session as the command exits, run `{{CMD}} code status <session-file> --result` and report here.
{{/interactive}}
{{#nonInteractive}}
Retain the initial `Session file: <path>` control line. End the launch turn without polling. When Claude Code wakes the session as the command exits, run `{{CMD}} code status <session-file> --result` and continue.
{{/nonInteractive}}
{{/claude}}

{{#codex}}
### Your harness: Codex

{{#interactive}}
Use your established background-execution facility with no time limit, and request escalated permissions for `{{CMD}} code`. Retain the initial `Session file: <path>` control line. End the launch turn on its acknowledgement without polling.
{{/interactive}}
{{#nonInteractive}}
Use your established background-execution facility with no time limit, and request escalated permissions for `{{CMD}} code`. Retain the initial `Session file: <path>` control line. End the launch turn without polling.
{{/nonInteractive}}

{{#interactive}}
When a completion bridge wakes the session, run `{{CMD}} code status <session-file> --result` and report here. Where none is configured, the report waits for the user's next message: at the start of each later user turn, before anything else, run that command for every pending run, and report the ones that finished.
{{/interactive}}
{{#nonInteractive}}
When a completion bridge wakes the session, run `{{CMD}} code status <session-file> --result` and continue.
{{/nonInteractive}}
{{/codex}}

{{#agy}}
### Your harness: Antigravity

Run every `{{CMD}}` command with `run_command` and `BypassSandbox: true`. The sandbox hides the network, a `node` that a version manager links under `/run/user/<uid>`, and the main checkout of a linked worktree. The agent also writes outside the workspace.

Launch `{{CMD}} code … --quiet` as a background task: `IsDaemon: false` and the shortest `WaitMsBeforeAsync`. `--quiet` keeps the transcript out of the completion message, which carries the command's full output. A background task has no time limit.

{{#interactive}}
Retain the initial `Session file: <path>` control line. End the launch turn on its acknowledgement without polling. Antigravity wakes the session with a system message when the command exits: run `{{CMD}} code status <session-file> --result` then, and report here.
{{/interactive}}
{{#nonInteractive}}
Retain the initial `Session file: <path>` control line. End the launch turn without polling. Antigravity wakes the session with a system message when the command exits: run `{{CMD}} code status <session-file> --result` then, and continue.
{{/nonInteractive}}
{{/agy}}
{{/codingAgent}}

## After a run completes

Read a finished run with `{{CMD}} code status <selector> --result`, from the run's worktree. The selector is the session file, `--ticket <id>` or `--meta <key>`; the last two select the newest matching run. The output holds `status` (`succeeded` or `failed`), `exitReason`, the agent's `sessionId` and the Result block. A run that is still `running` shows its metadata only.

An `exitReason` of `auth_required` (`{{CMD}} code new/resume` exits `2`) means the agent is not authenticated on this machine. The command's diagnostic holds the login instructions of the selected profile; the Result block opens with them, followed by the agent's own error. Relay the instructions to the user unchanged, without that error. Do not retry until the agent is authenticated. Other launch/run failures exit `1`; success exits `0`. A successful `status` query exits `0` even for a failed run: read its `status` and `exitReason`.

An `exitReason` of `wake_cap` means that the run succeeded but used all its wake turns: the agent's background jobs still held work after its final turn, and those still running were stopped. Read the report, and continue with `{{CMD}} code resume` when it shows unfinished work.

Verify the result before reporting it: for a run that changed code, run `{{GUIDE}} change-wrap-up` and follow it. Do not reconstruct what happened: no re-running the agent, no fetch or merge, no `git` archaeology to double-check its account. The session file is authoritative for that.

The report relays the agent's claim and what you verified. Report a failed run or a failing check plainly, and propose the next step. A fix is new work, in a new run; never retry silently. Keep session files, directories and records in place: they are the durable audit trail. When a session turns bad, start a new one.

{{#oc}}
### The completion wake

The chained wake fires when the backgrounded `{{CMD}} code` exits. This session receives a heartbeat, often as a plain heartbeat poll with no message text.
{{#ocApp}}

In this conversation, the run's exit brings two turns, about ten seconds apart: OpenClaw's `Exec completed` notice, then the chained wake as a heartbeat. Both are completion wakes. The first finds the run pending and reports it; the second finds it reported.
{{/ocApp}}

**First, decide whether this heartbeat needs a report.** A heartbeat is a completion wake only while a run is pending. Once you have reported the outcome, later heartbeats for that run need nothing. End them with exactly `HEARTBEAT_OK`, alone.

Any heartbeat received while an `{{CMD}} code` run is **still pending** enters this completion procedure:

1. **Reconcile and read the run.** Run `{{CMD}} code status <session-file> --result` from the run's worktree when you retained its path. Otherwise, for a ticket run, use `{{CMD}} code status --ticket <id> --result`, including `side-N`. For a run tagged with this session's key, use `{{CMD}} code status --meta <KEY> --result`: it selects the newest run carrying that key, wherever it sits under `.plans/`. The shared worktree may hold runs from other threads, so never select its newest run indiscriminately. If it reports `running`, keep the run pending and end the turn with exactly `HEARTBEAT_OK`.
2. **Verify, then report — one message that ends the turn.** Any `{{CMD}} code` run launched from this completion turn — a manual test, a review, the next work item — launches exactly like the first one: backgrounded, with the chained completion wake. Its report becomes the launch acknowledgement, and the outcome lands on that run's own wake. Then report, in the user's language, where the work was requested:

   `Coding run {succeeded | failed} — the agent reports: {one-line summary of the Result block}. {What you verified.}`

   For a consultation, answer it directly from the findings; include a failure or uncertainty when relevant. The coding-run template above is for change reports.

   The report is the plain text that ends the turn. It must be the turn's **final message**: text written between tool calls may never post. Never follow it with `NO_REPLY`, `HEARTBEAT_OK`, a duplicate message-tool post, or another tool call.

The fix of a failing check is a fresh run with its own completion wake; the wake you were answering is discharged by your report.
{{/oc}}

## CLI reference

```
{{CMD}} code new --protocol <protocol> (--ticket <id> | --no-ticket) [--message "..."]
{{CMD}} code new --catchup --ticket <id> [--protocol <protocol>] [--message-file <path|->]
{{CMD}} code new --message "..."
{{CMD}} code resume <sessionId> [--protocol <protocol>] [--message "..."]
{{CMD}} code (new | resume <sessionId>) --message-file <path> [--quiet] [--meta <key>]
{{CMD}} code status (<session-file> | --ticket <id> | --no-ticket | --meta <key>) [--result]
{{CMD}} code quota [--profile <name>]
```

| Command | Description |
|---------|-------------|
| `new` | Start a new session. |
| `resume <sessionId>` | Continue an existing session. |
| `status` | Reconcile and show one run's durable status, including `contextTokens`. Select exactly one of the session file, `--ticket <id>`, `--no-ticket` or `--meta <key>`; the last three choose their newest matching run. Does not start the agent. |
| `quota` | Show the profile's native quota source and account limits. Accepts `--profile`; independent of the agent. |

| Option | Description |
|--------|-------------|
| `--profile <name>` | Select a complete named profile for new/resume/quota or agent-specific help; also accepted by `guide code`. Rejected on status. |
| `--protocol <p>` | One of `spec`, `plan`, `aad`, `description`, `review`, `merge`. Optional. |
| `--ticket <id>` | Ticket ID. With `status`, selects that ticket's newest run. `new --protocol` requires it, or `--no-ticket`. |
| `--no-ticket` | With `status`, selects the newest run outside a ticket. With `new --protocol`, `{{CMD}} code` reserves the next side ticket through `{{CMD}} ticket --side` and passes it to the agent. The reserved id is in the session file's path and `ticket:` frontmatter; pass it as `--ticket side-N` in later runs. |
| `--message "..."` | Message to send, written in English. `-m` is the short form. Required for `spec`, `aad`, and when neither `--protocol` nor `--catchup` is given. A message file also satisfies this requirement. |
| `--message-file <path>` | Read a UTF-8 message file; `-` reads stdin. Mutually exclusive with `--message`. |
| `--catchup` | Load the ticket history before the protocol and message. `new` only, requires a ticket. Alone, it returns a short synthesis. |
| `--model <model>` | {{MODEL_POLICY}}. A new session defaults to {{DEFAULT_MODEL}}; a resume keeps the session's model. Prefer the default (omit the flag). |
| `--effort <level>` | {{EFFORT_POLICY}}. A new session defaults to {{DEFAULT_EFFORT}}; a resume keeps the session's effort. Prefer the default (omit the flag). |
| `--meta <key>` | On `new/resume`, store an opaque handoff string verbatim in the session file's `meta:` frontmatter, for the run's later reader. On `status`, select the newest run carrying that exact value, anywhere in the session tree. A key unique to one run selects exactly that run. |
| `--quiet` | `new/resume` only. Suppress live transcript stdout, preserving the durable transcript, initial `Session file:` line, new `Session ID:`, and failure diagnostics. |
| `--result` | `status` only. Append a terminal run's final Result when present, without transcript output. Running runs show metadata only. No numeric final-text byte cap. |

`{{CMD}} code status` seals a `running` record only when its `machineId` matches this installation and its pid is conclusively gone or reused. Foreign, legacy and uncertain records stay `running`; a sealed run reports `status: failed`, `exitReason: terminated`. `{{CMD}} code quota` needs no `.plans` and starts no session. Its output belongs to the selected native quota CLI's account; account pairing with the agent is not verified.

### Profiles and resume

The current coding agent is `{{AGENT}}`, profile `{{PROFILE}}`.

{{PROFILES}}

Profile selection, native configuration directories, quota sources and settings migration are configured outside this guide: `{{CMD}} setup guide settings` documents them. A selection or settings error fails with the CLI's own diagnostic: report it, and never retry against another account.

`contextTokens` is what the run left in the agent's context window, measured from its last model response. It describes the conversation, so resuming a session carries the figure forward and each run reports a larger one.

The agent runs `{{CMD}} guide <protocol>` in the project.

{{PERMISSIONS}}. The agent needs read and write access to the work files under that policy. A worktree's `.plans` may be a symlink to the main worktree's, and a symlink grants no sandbox permission. Report missing access instead of enabling bypass permissions or granting the whole main repository.

For `new` runs, the agent's `Session ID:` is printed to stdout and recorded as `sessionId`, with `agent: {{AGENT}}`, in the session file's frontmatter. Save it for resume, which requires the same agent; agentless legacy sessions require a new session.
{{#codingAgent}}
{{#pi}}

A Pi assistant retains the session ID from authoritative `status --result` retrieval, without waiting at launch.
{{/pi}}
{{/codingAgent}}

**No protocol or catchup:** the message is sent as-is (no AlignFirst command). Use it to answer the agent's questions in an existing session, execute a plan in a new session, or ask a question:

```bash
{{CMD}} code resume <sessionId> --message "Your answer"
{{CMD}} code new --message "Execute the plan: \`.plans/AB-123/A2-plan.md\`"
```

When asking a question (not executing a plan) with `new` and no protocol, the agent will try to implement by default. End the message with a constraint: *"Do not implement anything. We need to talk first."*

## What the message carries

The agent reads the project's instructions, documentation and work files on its own. The message carries what it cannot read: the task, the user's requirements and decisions, and the globally installed tools the task needs, each named as **globally installed**. An agent that must wait on a ticket or a PR/MR is told about `{{CMD}} watch --guide`. Point at a review, a spec or a plan by its path instead of restating it. Your playbook stays with you, except where it says to pass a rule to the agent. A task you would have kept because it needs a global tool is one more thing to delegate.

A protocol launch trusts the protocol and the work files. Its message carries the protocol's input, as the examples below show, and nothing about how to apply the protocol. Without a request file, the input of `spec` or `aad` is the user's request, complete and faithful. Relay only what the user explicitly asked for that step, or what your instructions say about it, when the work files do not hold it.

## Tests, lint, build

The project's checks are routine hygiene. The agent usually runs them on its own; request only missing, relevant checks. Scope the automated checks and other development tooling you request to the task's needs, reusing valid results and skipping unnecessary work. Broaden for uncertain impact or project requirements. Report material omissions.

## Dev-server while working

Before non-trivial code changes, such as executing a plan, stop declared services with `{{CMD}} dev down`: they consume resources and may interfere with the work. Start them with `{{CMD}} dev` only when needed; default workspaces have no services. A running server may also stop automatically on its maximum duration: `{{CMD}} dev status` then reports DOWN, and you can start it again when needed.

## Spec-Plan-Execute workflow

The default workflow. Always start with it, except for very insignificant tasks.

For large work, do not rush. Decompose it yourself only when the concerns are truly distinct; otherwise write one big spec, iterate on discussing it with the agent, then translate it into one or several plans.

1. **Spec** — `{{CMD}} code new --protocol spec --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"`. The agent investigates and asks questions; save the session id. Iterate until it writes the spec file.
2. **Plan** — the spec run's context decides where planning happens. Read `contextTokens` from `{{CMD}} code status`, then follow "Where the plan runs" below.
3. **Execute** — `{{CMD}} code new --message "Execute the plan: \`.plans/AB-123/A2-plan.md\`"`. The agent implements and writes a summary file.
   For a main plan, end the message with *"Commit at each step."* This sentence belongs to the launch of the implementing session, never to a plan launch.
4. **Commit** — use the suggested commit message from the spec file. After a main plan, the commits already exist; only commit what the run left uncommitted.

{{#interactive}}
Run the chain end to end. The plan is a step of the implementation, not a checkpoint for your user to clear: the moment it's written, launch the execution and tell your user in one line that it started.
{{/interactive}}
{{#nonInteractive}}
Run the chain end to end. The plan is a step of the implementation, not a checkpoint: the moment it's written, launch the execution.
{{/nonInteractive}}

### Where the plan runs

Planning in the spec's own session is cheaper: the agent already holds the investigation. That advantage ends once the session fills up, because the spec discussion competes with the planning work for the same context window. `contextTokens` in the `{{CMD}} code status` output is the measure; the threshold is **160k**.

Read `contextCompacted` first. When it is `true`, the agent compacted the conversation: the investigation now survives only as a summary, so the advantage of staying is already gone. Plan in a fresh session whatever `contextTokens` says. Treat an empty `contextTokens` the same way — `contextTokensError` says why the figure is missing, and an unknown occupancy is not a reason to gamble on staying.

**Below 160k — plan in the spec session.** Send the protocol with no message:

```bash
{{CMD}} code resume <sessionId> --protocol plan
```

**At or above 160k — make the spec stand alone, then plan in a fresh session.** The next session reads the spec file and nothing else, so the spec must carry every decision the discussion settled. Ask for that first, in the session that holds the discussion:

```bash
{{CMD}} code resume <sessionId> --message "Ensure this spec is self-sufficient: another session will write the plans from it."
```

Then start the planning session, naming the spec so the agent does not have to guess among the ticket's files:

```bash
{{CMD}} code new --protocol plan --ticket AB-123 --message "Spec: \`.plans/AB-123/A1-spec.md\`"
```

Either way the agent writes the plan file, or several sub-plans and a main plan for large work.

## Light workflow (AAD)

For one-shot changes or follow-up adjustments right after executing a plan. The agent investigates, discusses, then implements in one session.

```bash
{{CMD}} code new --protocol aad --ticket AB-123 --message "Request: \`.plans/AB-123/A1-request.md\`"
```

Answer questions as in the spec flow. The agent implements and writes a summary file, which carries a suggested commit message. Commit with it.

### Escalation to a spec

If the discussion reveals that the work needs a specification, stop AAD and switch within the same session. Resume without a protocol, and begin the message exactly as follows before giving the discussion answer:

```text
Stop AAD now. Start a spec instead (alignfirst).

<discussion answer>
```

## Catch up on a ticket

`--catchup` gives a new session the ticket's history (requests, specs, reviews, summaries) before the protocol and message. Use it when the ticket has prior work, for a status synthesis, or to start AAD or spec on an existing ticket:

```bash
{{CMD}} code new --ticket AB-123 --catchup                  # short synthesis of the history
{{CMD}} code new --ticket AB-123 --catchup --protocol aad --message-file - <<'END_ALIGNFIRST_MESSAGE'
Investigate `someFunction()` and the literal expression $(example).
END_ALIGNFIRST_MESSAGE
```

Prefer `--message-file` for long or multi-line messages. A quoted heredoc delimiter keeps quotes, backticks and dollar signs literal in Bash.

## Other protocols

- **description** — `{{CMD}} code new --protocol description --ticket AB-123`. Writes a PR/MR description for committed work. No discussion.
- **review** — `{{GUIDE}} code-review` holds the review workflow.
- **merge** — `{{CMD}} code new --protocol merge --ticket AB-123`. Resolves conflicts and summarizes tricky resolutions. Pass the incoming branch via `--message` to start the merge.

## Answering the agent's questions

During spec and AAD sessions each question opens a topic, `T1`, `T2`…, with a ➡️ recommendation. Resume **without a protocol** to answer. Compose the answers in English, all in one message, numbered to match:

```bash
{{CMD}} code resume <sessionId> --message \
  "T1 - Explore the codebase and give me your opinion.
T2 - Is that a good design? We need the cleanest code possible.
T3 - Yes, it should be optional."
```

A question your reply skips or answers partially stays open under its topic. Accept a whole round only once your user has settled every decision that is theirs: "All recommendations accepted, except T3: <what to do instead>." That phrase accepts the agent's recommendations. When your user accepted a recommendation of yours that departs from the agent's, state that answer under its topic.

**Technical questions** — architecture, patterns, existing behavior, anything answerable by reading the code. Never escalate these to the user. Push the agent to investigate: *"Explore the codebase to find out, and give me your opinion."*, *"Do not rush. Take the time to fully understand the situation first."*, *"What would be the elegant, proper, simple yet robust solution?"*, *"Check if a similar pattern is already implemented elsewhere in the codebase."*

{{#interactive}}
**Functional or UX questions** — product behavior, user-facing decisions, business rules. These need human judgement: escalate to your user under the agent's topic number, as "Questions for the user" in your working-session guide describes, then relay the answer.
{{/interactive}}
{{#nonInteractive}}
**Functional or UX questions** — product behavior, user-facing decisions, business rules. Decide those where a wrong guess is cheap to correct. Ask the others through the question channel under the agent's topic number, as "Questions for the user" in your working-session guide describes.
{{/nonInteractive}}

When in doubt, ask the agent to explore first. Escalate only when the question truly cannot be answered from the codebase.
