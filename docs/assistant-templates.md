---
title: Assistant Templates
summary: How one set of guide templates serves every assistant context, and the rules that keep it coherent.
read_when:
  - changing the structure of an assistant guide template, or adding a topic
  - writing a sentence that differs by platform, surface, harness or role
---

# Assistant Templates

The guides of the AlignFirst Assistant render from `packages/alignfirst/templates/assistant/`. It holds the entry guide `playbook/entry.md`, the playbook and its topics under `playbook/`, the delegation guide `code.md` and the project guide `project.md`. The partials of each harness lie in `templates/harness/`. [The Guide Render](assistant-architecture.md#the-guide-render) gives the facts a render takes from its invocation. [Writing Instructions for OpenClaw](openclaw-assistant/writing-instructions-for-openclaw.md) gives the wording rules that model runs taught.

## Contexts

One set of templates serves four contexts. The `openclaw` platform has three: a Slack thread, a Discord thread and an app conversation. The `codingAgent` platform is a coding agent acting as the assistant. `project.md` serves both platforms, without `--channel`.

## Entry guide, playbook, entry topics

`alignfirst assistant guide` without a topic prints the entry guide, which routes the session to its entry topic: `working-session`, `channel-handling` or `dispatcher`. The first two print after the playbook, so a session reads its core in two calls. A dispatcher runs `playbook` first: the playbook and its guide together outgrow one output, and the size limit bounds each alone. `src/assistant/guide/topics.ts` lists the topics of each context.

Under `codingAgent`, each session gets the one route of its role: `dispatcher` for a dispatcher, `working-session` for any other. The user alone starts a dispatcher. No text may invite an assistant to decide by itself that a situation calls for one.

The text of a dispatcher lives in `dispatcher.md`, which stands without the working-session guide. Its readers are a dispatcher and a caller outside any harness, such as a terminal. Both get the same render, so the guide holds no session block and no slot.

## Blocks

A block keeps its lines only in the renders that hold its fact. `src/assistant/guide/render-template.ts` lists the facts of each context and the nesting rules. A misplaced, unknown or unclosed block fails the render.

- `{{>slot}}`, alone on a line inside a `codingAgent` block, takes the partial `<id>/<slot>.md` of the assistant's harness. The render fails without it, unless the slot is optional: `{{>slot?}}`.
- For an unrecognized harness, a slot takes every partial, in registry order. A partial therefore names its harness, as in "In Antigravity, …".
- Each partial repeats a text that several harnesses share.
- `handover` and `autoHandover` are not `interactive` forks: Codex gets none of their text. `fork-lines.txt` still lists their lines, which no non-interactive render holds.
- `undispatched` holds wherever `dispatched` does not, OpenClaw and the dispatcher included.
- Runs of blank lines collapse to one after rendering, which repairs the gaps of dropped blocks, and loses a double blank line of a template.

## One text for every context

The platforms behave alike, and a guide says a thing once for all of them. A block holds only what its context structurally needs: a surface's tool or sentinel, the thread's starter and takeover, the channel session. Reword a sentence so that every context shares it before duplicating its paragraph. A paragraph is one line. A fact that one context adds to a shared list item therefore takes an indented line, inside that context's block, right after the item.

A rule is stated in one owner section. Other places cite the owner or stay silent.

| Rule | Owner |
| --- | --- |
| The assistant's role, and "the agent" | The opening of `playbook.md` |
| Speaking up on a request that looks wrong | The opening of `playbook.md` |
| Delivery | "Delivery", `playbook.md` |
| What a message between sessions is worth | "Messages between sessions", `playbook.md` |
| No protocol for bootstrap and operational work, no ticket context for operational work | "Tickets and AlignFirst protocols", `playbook.md` |
| The assignee of a ticket, its moves, and the 👀 reaction | "The board", `playbook.md` |
| The user of a non-interactive run, and how it asks and tells | "Running without a user", `playbook.md` |
| Reading a guide in full | The closing line of `entry.md`, and "Runbooks" in `working-session` |
| The values of work on a ticket, asking for a missing one, the work-files gate, the known-ticket preflight | Step 3, `working-session` |
| The runbook of a request | Step 4, `working-session` |
| `sync` | "Work files and documentation", `working-session` |
| The ticket of a change, and of any work that arrives without one | Step 1, `change` |
| The request capture | Step 2, `change` |
| The re-read of the ticket or the message check before the PR/MR | "Merge/Pull requests", `change-wrap-up` |
| Workspace setup before any other action | The opening of `project-workspace-setup` |
| The `[WORKSPACE]` banner | Step 4, `project-workspace-setup` |
| The push of a base merge | "Updating a branch with the base branch", `project-workspace-setup` |
| The two cases of a code review | The opening of `code-review` |
| The ticket handover | `ticket-handover` |
| The background launch, the completion, and where `alignfirst code` runs | `code.md` |
| The content of a delegation message | "What the message carries", `code.md` |
| The stance toward the agent and its proposals | "Managing the agent", `code.md` |
| The read of a ticket at the end of a run, and the dispatcher's 👀 | "The events", `dispatcher.md` |
| The line that ends a resume message | "The assistants", `dispatcher.md`, copied in `composeResumeMessage` |

A numbered sequence keeps a bare command at its place when the order matters. Its explanation and its condition live in the owner.

Three recalls repeat a rule at the point of action, inside their context's block:

- OpenClaw, Step 4 of `project-workspace-setup`: the message that ends the setup turn carries the `[WORKSPACE]` banner again.
- OpenClaw, `code.md`: the launch acknowledgement is the plain text that ends the launch turn.
- Thread, before a first coding delegation: apply the playbook's takeover-turn checkpoint. Step 7 of `project-workspace-setup`, Step 3 of `consultation` and the creation procedure of `project-lifecycle` recall it.

The OpenClaw wake procedure of `code.md` also keeps its own final-message rule.

Check an edit by rendering each context's guides before and after.

## Step numbers stay aligned

Cross-references cite step numbers, as in "Step 5 of `{{GUIDE}} project-workspace-setup`". When a step differs by context, each context gets its own step under the same number, as Steps 1 and 2 of `working-session` do. The step holds its content or a one-line skip. Every shared reference then stays valid.

## Prose for a coding agent

The user talks to the `codingAgent` assistant in the session's conversation. Each task belongs to one project: by default the repository where the session started, or one designated by a path.

- Its prose names no OpenClaw tool, surface or sentinel: no thread, channel, `message`, `exec`, `thread_handoff`, `HEARTBEAT_OK` or `NO_REPLY`.
- A `{{#conversation}}` block is `codingAgent` prose too, since the app conversation reuses it. App-only facts go in `{{#ocApp}}`.
- Only `project-lifecycle` uses `alignfirst project` and the project inventory.
- A command keeps its bare form, with its directory named in prose, as in "from PROJECT_PATH". The session's working directory never moves, and the playbook states once how to set a directory for one command.
- "The session's worktree" and "the session's branch" keep their literal meaning: a task on another project has no session workplace.

## Non-interactive prose

Nobody answers a non-interactive assistant during its run, a turn of a dispatcher included. The guides hold one text, written for the assistant whose user is in the conversation. "Running without a user" in `playbook.md` owns the translation: how the non-interactive reader asks and tells.

A fork on `{{#interactive}}` and `{{#nonInteractive}}` holds an act that differs, never a way to reach the user, and only the sentence that differs. The shared sentences sit outside it, each on its own line.

A new fork needs such a reason and its lines in `test/assistant/fork-lines.txt`, which `guide-renders-suite.ts` checks. The nine forks:

| Fork | Reason |
| --- | --- |
| `entry.md`, the reader | Its situation. |
| `playbook.md`, who "the user" is | A pointer to the owner. |
| `playbook.md`, "Running without a user" | The translation. |
| `code.md`, the wake after a launch | A turn that ends on a report ends the run. |
| `working-session`, Step 4, the dispatch route | A report needs its outcome. |
| `working-session`, "Delegation", the waits | A run that waits for a person never delivers its report. |
| `project-workspace-setup`, Step 5 | The non-interactive assistant commits a WIP and merges without asking. |
| `change-wrap-up`, after the PR/MR | The report is delivered only once the run ends, after the CI. |
| `project-rules`, a learned rule | A proposal must not keep a finished run waiting. |

`fork-lines.txt` also lists the forks on `{{#dispatched}}`: the 👀 of the dispatcher, and the message check of `change-wrap-up`.

A text that an assistant reads says "whoever started you" for the receiver of its report: a dispatcher, a person or an automation.

## Dispatcher prose

Five value tokens belong to the dispatcher guide alone: QUESTION_CHANNEL, TICKET_PROJECT, READY_TICKET, QUESTION_TICKET and FEEDBACK_ISSUE. The guide defines each one by its source, a line of the `# Dispatcher Settings` section. Otherwise, a model looks for a variable of that name. Typeset a token as PROJECT_PATH: bare in prose, bold where it is defined, in backticks only inside a quoted line of output. The words "question channel" appear only where the guide defines QUESTION_CHANNEL.

The guide says once who the user is on a board, in "The start place and its settings". "Turns" says once what a message of the user is. A rule that depends on one of them names it and restates nothing.

A dispatcher never reads the working-session guide, yet it reads the playbook, `code`, `workspace-cleanup`, `work-files-setup` and `watch --guide`. Under `codingAgent`, a sentence of these guides that a dispatcher reaches holds for both cores. It states its instruction in full where it can, as item 2 of "After a merge" in `workspace-cleanup` does. Otherwise, the dispatcher guide owns the exception, in one place. "Questions" owns asking, "Turns" the waits and the report, and "The watches" `watch next` and the discussion watch.

"Questions" in the dispatcher guide restates the question block of `working-session`, with the letter `D`. An edit of one applies to the other.

## Placeholders

- Write every command as `{{CMD}} …`. It renders the caller's command form.
- Write a guide call as `{{GUIDE}} <topic>`. Under `openclaw`, it renders with `--channel <surface>`, so the model carries the surface into every later call.
- Write the [AlignFirst home](alignfirst-home.md) as `{{ALIGNFIRST_HOME}}`. The literal `~/.alignfirst` serves only for the install store.
- The entry guide writes its routes literally, apart from `{{ENTRY_GUIDES}}`.

`render-template.ts` and `guide-cli.ts` define the placeholders and the renders that hold each one. A test fails on a placeholder left in a rendered guide.

## Core and runbooks

A harness truncates a long command output. Every rendered guide therefore stays under 25,000 characters under `codingAgent` with a recognized harness, and under 40,000 under `openclaw` (`test/assistant/guide-renders-suite.ts`). No test bounds the renders for an unrecognized harness. An operator shell, without an output cap, or a session with the markers of several harnesses receives them. The global assistant instructions fall outside the limits too: their author keeps them short.

When a guide reaches its limit, sharpen it: the limit stays.

The core is the entry topic a session reads: `working-session`, or `dispatcher` for a dispatcher. A section stays in the core when most of its sessions need it. It becomes a runbook, read when its situation arises, when only some do. The core resolves what a request needs, routes it and holds the go-ahead rule.

Step 4 of `working-session` alone names the runbook of a request. Its "Runbooks" section lists the others, `ticket-handover` included, each read at a moment of its own. `change` carries a request that changes code, its workflows included. `code`, the manual of running the agent, is read at session start. `change-wrap-up` holds the guidance of the completion turn.

A cross-reference depends on where its target lives:

| Target | Form |
| --- | --- |
| Another guide | Its command, `{{GUIDE}} <topic>` |
| A core section, cited from a runbook or `code.md` | Its title, then "in your working-session guide" or "from your working-session guide". No command: the core is already in the session. |
| A section of another guide | Its title, then "in `{{GUIDE}} <topic>`" |
| A section of the same guide | Its title alone |

## Project assistant instructions

`{{CMD}} assistant context` prints the project's conventions, workspace guidance, assistant settings, tracker, dispatcher settings (for a dispatcher) and assistant instructions (`src/commands/assistant-context.ts`). The guides call it once per project and per session, from the session workplace or from PROJECT_PATH (Step 3 of the working session). They call it again from the settled workplace when it differs (Step 7 of `project-workspace-setup`). A `codingAgent` session started outside its task's project also reads the context of the repository where it started (Step 1 of the working session). Edits go to the file that `locations.assistantInstructionsFile` of `config --json` names. A render reads no project file, so no block depends on one.

One session can carry several projects, so a per-project setting reaches the texts as a line of `assistant context`, which a guide cites by its label.
