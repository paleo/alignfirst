# Writing workspace & playbook files — heuristics

Hard-won notes from tightening the `myassistant` workspace files (`openclaw-assistant-tests/workspace/*.md`) and the guide templates (`packages/alignfirst/templates/assistant/playbook/*.md` and `code.md`, printed by `alignfirst assistant guide`) against test regressions. Read before editing any of these files. Read [`openclaw-context-engineering.md`](./openclaw-context-engineering.md) first for the loading model, and [`openclaw-test-architecture.md`](./openclaw-test-architecture.md) for how the harness exercises them.

## Shared templates

The playbook templates and `code.md` serve four contexts: a Slack thread, a Discord thread and an app conversation under `openclaw`, and `codingAgent`, a Claude Code, Codex, Pi, Antigravity or Grok Build session acting as the assistant. `project.md` serves both platforms, without `--channel`.

### Entry guide, playbook, entry topics

`alignfirst assistant guide` without a topic prints the entry guide, `entry.md`, which routes the session to its entry topic. The three entry topics, `working-session`, `channel-handling` and `dispatcher`, print the playbook, then the topic: a session reads the entry guide, the playbook and its topic in two calls. The topics are keyed by context (`thread`, `app`, `codingAgent`) in `packages/alignfirst/src/assistant/guide/topics.ts`.

Under `openclaw`, the entry guide routes on the turn metadata to `working-session` or `channel-handling`. Every topic but `project` takes `--channel <slack|discord|app>`, and `--channel` alone prints the surface's `playbook.md`.

Under `codingAgent`, the entry guide gives an interactive session two routes, the exception first:

1. The user asks, in so many words, to dispatch tickets or to act as a dispatcher: `dispatcher`, the guide of a dispatcher.
2. Otherwise: `working-session`. This covers any other request, a session opened without a request, and any doubt.

The number of tickets a request names never opens the first route, and no text invites an assistant to decide by itself that a situation calls for a dispatcher. A non-interactive run gets one route, which `{{ENTRY_TOPIC}}` renders from its role.

### Blocks

A block names a fact, each marker alone on its line. A line is kept when every block around it holds:

| Context | Facts |
| --- | --- |
| Slack | `oc`, `ocSlack`, `ocThread`, `interactive` |
| Discord | `oc`, `ocDiscord`, `ocThread`, `interactive` |
| App | `oc`, `ocApp`, `conversation`, `interactive` |
| `codingAgent` | `codingAgent`, `conversation`, the assistant's harness: `claude`, `codex`, `pi`, `agy` or `grok`, all five when unrecognized; `interactive`, or `nonInteractive` for an assistant that `alignfirst assistant new` started |

```text
{{#oc}}
Text only for OpenClaw.
{{#ocSlack}}
Text only for Slack.
{{/ocSlack}}
{{/oc}}
{{#codingAgent}}
Text only for a coding agent.
{{/codingAgent}}
```

Assistant instructions are read at execution time through `{{CMD}} assistant context`: once per project and per session, from the session workplace or from PROJECT_PATH (Step 3 of the working session), and again from the settled workplace when it differs (Step 7 of `project-workspace-setup`). A `codingAgent` session started in a repository that is not the project of its task also reads the context of that repository, once per session (Step 1 of the working session). The command prints project guidance, the assistant settings (`# Assistant Settings`), the dispatcher settings (`# Dispatcher Settings`), then the project's optional assistant guide, `ASSISTANTS.md`. Use `locations.assistantInstructionsFile` from `config --json` to locate edits; it always names the file to read, edit or create. Guide rendering does not inspect project filenames or offer project-file condition blocks. A per-project setting reaches the texts as a line that `assistant context` prints and that a guide cites by its label, never as a block: the renderer reads no project configuration, and one session can carry several projects.

A platform block sits at the top level. A surface block and `{{#ocThread}}` never sit inside a `{{#codingAgent}}` block, and `{{#conversation}}` sits anywhere. A harness block, `{{#claude}}`, `{{#codex}}`, `{{#pi}}`, `{{#agy}}` or `{{#grok}}`, sits inside a `{{#codingAgent}}` block, never inside another harness block. `{{#interactive}}` and `{{#nonInteractive}}` sit anywhere too. An unknown name, a misplaced block, an unclosed block or a stray closing marker fails the render, naming the template and the line.

Blocks have no "or": text shared by several harnesses is repeated in each of their blocks. A harness block names its harness, as in "In Antigravity, …", because an unrecognized-harness render prints every harness block.

After block removal, runs of blank lines collapse to one, which repairs the gaps left by dropped blocks. Keep the templates free of double blank lines: the collapse would remove them from the rendered output.

### One text for every context

The platforms behave alike, and a guide says a thing once for all of them. A block holds only what its context structurally needs: a surface's tool or sentinel, the thread's starter and takeover, the channel session. Prefer rewording a sentence so that every context shares it over duplicating its paragraph. A paragraph is one line, so a fact that one context adds to a shared list item goes on an indented line of its own, inside that context's block, right after the item.

A rule is stated in one owner section. Other places cite the owner or stay silent.

| Rule | Owner |
| --- | --- |
| The assistant's role, and what "the agent" is | The opening of `playbook.md` |
| The delivery rule | "Delivery" in `playbook.md` |
| Bootstrap and operational work use no protocol; operational work has no ticket context | "Tickets and AlignFirst protocols" in `playbook.md` |
| Who the user is for a non-interactive run | "Running without a user" in `playbook.md` |
| Reading a guide in full | The closing line of `entry.md`, and the definition of a runbook in "Runbooks" of `working-session` |
| The values of work on a ticket and asking for a missing one, the work-files gate, the known-ticket preflight | Step 3 of `working-session` |
| The runbook of a request | Step 4 of `working-session` |
| `sync` | "Work files and documentation" in `working-session` |
| The ticket of a change, and of any work that arrives without one | Step 1 of `change` |
| The request capture | Step 2 of `change` |
| The push of a base merge | "Updating a branch with the base branch" in `project-workspace-setup` |
| The two cases of a code review | The opening of `code-review` |
| The background launch and the completion, and where `alignfirst code` runs | `code.md` |
| The content of a delegation message | "What the message carries" in `code.md` |
| Workspace setup comes before any other action | The opening of `project-workspace-setup` |
| The `[WORKSPACE]` banner | Step 4 of `project-workspace-setup` |

A numbered sequence keeps a bare command at its place when the order matters; its explanation and its condition live in the owner.

Three recalls repeat a rule outside its owner, each as one line in its context's block, at the point of action:

- OpenClaw, Step 4 of `project-workspace-setup` — the message that ends the setup turn carries the `[WORKSPACE]` banner again.
- OpenClaw, `code.md` — the launch acknowledgement is the plain text that ends the launch turn.
- Thread, before a first coding delegation, in Step 7 of `project-workspace-setup`, Step 3 of `consultation` and the creation procedure of `project-lifecycle` — apply the playbook's takeover-turn checkpoint.

The OpenClaw wake procedure of `code.md` also keeps its own final-message rule.

Editing the OpenClaw text is ordinary work and requires no scenario run. Check an edit by rendering each context's guides before and after it.

### Step numbers stay aligned

Cross-references cite step numbers, as in "Step 5 of `{{GUIDE}} project-workspace-setup`". When a step differs by context, each context gets its own step under the same number, with its own content or a one-line skip, as Steps 1 and 2 of `working-session` do. Every shared reference then stays valid without renumbering.

### `codingAgent` prose

The user talks to the `codingAgent` assistant in the session's conversation. Each task belongs to one project: by default the repository where the session started, or one designated by a path. Its prose names no OpenClaw tool, surface or sentinel: no thread, channel, `message`, `exec`, `thread_handoff`, `HEARTBEAT_OK` or `NO_REPLY`. Only `project-lifecycle` uses `alignfirst project` and the project inventory there. A `{{#conversation}}` block is `codingAgent` prose too, since the app conversation reuses it; app-only facts go in `{{#ocApp}}`. A command keeps its bare form, with its directory named in prose, as in "from PROJECT_PATH": the session's working directory never moves, and the playbook states once how to set a directory for one command. "The session's worktree" and "the session's branch" keep their literal meaning: a task on another project has no session workplace.

### Non-interactive prose

An assistant started by `alignfirst assistant new` is non-interactive: nobody answers it during the run. "Running without a user" in `playbook.md` owns its rules: who the user is, how it asks, the decisions it takes itself, the end of the run and its `Outcome:` line. Five rules shape the templates:

- **A local instruction.** The reader sees one render and acts on the sentence in front of it. Wherever the non-interactive reader must act differently, the sentence sits in an `{{#interactive}}` block and its counterpart in a `{{#nonInteractive}}` block, under the same step number. A sentence that holds for both readers has no fork.
- **A fork holds the sentence that differs.** The sentences shared by both readers sit outside it, each on a line of its own. In a list item, the forked sentence is an indented line right after the item. A fork whose two sides act differently stays whole.
- **One act, one phrase.** A counterpart that asks says "ask in your report", in those words. "Running without a user" defines the phrase: put the question in the report and end the run with `Outcome: waiting for an answer`, without waiting.
- **The net.** No template can fork a text that people wrote. "Running without a user" therefore states that an instruction to ask the user (explicitly or with no other addressee named), or to wait for an approval or a confirmation, means asking in the report wherever the reader meets it: in a guide, in the global assistant instructions or in a project's assistant instructions.
- **Lines that only inform.** An acknowledgement or an announcement stays a line of the conversation and needs no fork.

The dispatcher role has no block. Its text lives in `dispatcher.md`, which stands without the working-session guide and serves both kinds of dispatcher. Its "Questions" section owns how a dispatcher asks, on the ticket board, and replaces for it the asking rule of "Running without a user". A text that an assistant reads says "whoever started you" for the receiver of its report: a dispatcher, a person or an automation started it.

Four value tokens belong to the dispatcher guide alone: QUESTION_CHANNEL, TICKET_PROJECT, SPEC_REQUEST and SPEC_READY. The guide defines each one by its source: a line of the `# Dispatcher Settings` section that `{{CMD}} assistant context` prints from START_PATH. Naming the source keeps a model from looking for a variable of that name. Typeset a token as PROJECT_PATH: bare in prose, bold where it is defined, in backticks only inside a quoted line of output. The words "question channel" appear only where the guide defines QUESTION_CHANNEL.

The guide defines the deciders once, in "The start place and its settings": the people whose comments and reviews stand for the user on the board. A rule that depends on them names "a decider" and restates nothing.

### Placeholders

Write every command as `{{CMD}} …`. It renders the caller's command form, such as `alignfirst` or `npx -y alignfirst`. Write a guide call as `{{GUIDE}} <topic>`: it renders as `<form> assistant guide --channel <surface>` under `openclaw` and `<form> assistant guide` under `codingAgent`, so the model carries the surface into every later call. The entry guide writes its routes literally, apart from `{{ENTRY_TOPIC}}`, and `{{CMD}} assistant guide project` takes no channel. `{{PROJECTS_ROOT}}` exists under `openclaw`, and in `project-lifecycle` under `codingAgent`, where the render fails without `project.root`. Placeholders are replaced after block rendering, and the tests fail on any placeholder left in a rendered guide.

### Core and runbooks

A harness truncates a long command output, so every rendered guide stays under 25,000 characters under `codingAgent` with a recognized harness, and under 40,000 under `openclaw`. `packages/alignfirst/test/assistant/guide-renders.test.ts` enforces the first limit, and `packages/alignfirst/test/openclaw/guide-renders.test.ts` the second, both in CI. The unrecognized-harness render of `guide code` holds every harness block and stays outside the test: nothing bounds its size. An operator shell, which has no output cap, receives it. So does a session whose environment carries the markers of several harnesses; setting `ALIGNFIRST_ASSISTANT_HARNESS` restores its own render. The global assistant instructions that the entry guide appends from `~/.alignfirst/ASSISTANTS.md` fall outside these limits: their author keeps them short.

When a guide reaches its limit, the limit stays. Challenge every other part of the guide: there is often a way to make it sharper and more concise, and to make its instructions more precise at the same time.

The core is the entry topic a session reads: `working-session`, or `dispatcher` for a dispatcher. A section stays in the core when most of its sessions need it. It becomes a runbook, read when its situation arises, when only some sessions need it. A guide read at a moment of its own, such as the completion turn, is a runbook too. The core resolves what a request needs, routes it and holds the go-ahead rule. Step 4 of `working-session` is the only place that names the runbook of a request, and its "Runbooks" section lists the runbooks read at a moment of their own. `change` carries a request that changes code, workflows included. `code` is the manual of running the agent, read at session start. Guidance used only on the completion turn lives in `change-wrap-up`.

A cross-reference depends on where its target lives:

- The core and a runbook cite another guide by its command, `{{GUIDE}} <topic>`.
- A runbook or `code.md` cites a core section by its title followed by "in your working-session guide" or "from your working-session guide", without the command: the core is already in the session.
- A section of another guide is cited by its title followed by "in `{{GUIDE}} <topic>`".
- A section title alone is cited only inside the same guide.

A dispatcher never reads the working-session guide, yet it reads `code` and `workspace-cleanup`. Under `codingAgent`, a sentence of these two guides that a dispatcher reaches holds for both cores:

- It states its instruction in full where it can. Item 2 of "After a merge" in `workspace-cleanup` does so in a `{{#codingAgent}}` block, while its `{{#oc}}` block keeps the citation of the working-session guide.
- Otherwise the dispatcher guide resolves the citation: its "Questions" section says that it applies where a guide cites "Questions for the user" in the working-session guide. The same section replaces, for a dispatcher, "ask in your report" and "ask the user" where these two guides say them.

## One rule, stated once

No "Important:", no all-caps emphasis, no triple-bullet restatement of the same point. There are a lot of things that matter. The more you insist, the more diluted later content becomes.

State a simple rule through its trigger and action. Add procedural detail only when needed to carry it out or resolve a concrete ambiguity.

## Address the session doing the work

The OpenClaw session itself reads the playbook. Address it directly with "you" and imperative verbs. "On the first turn of your session, react…" gives the reader both a trigger and an action. Keep the session's lifetime distinct from the thread's history: a fresh session can take over an old thread.

## Name the delegate by its role

The playbook calls the delegate **the agent**: the coding agent launched with `alignfirst code`. The word translates well, and "the agent's harness" names the software that runs it, the value of a coding profile's `harness` field. The playbook also states that the assistant is never an agent, since its own harness may be Claude Code, Codex, Pi, Antigravity, Grok Build or OpenClaw. The playbook once used a command name as a noun ("alcode reads the repository"), which invites the model to run a command by that name, even after a rename.

## Keep the activation message static

The plugin sends exactly `Take over this thread.` from `AlignFirst Service`. The playbook owns claim, history recovery, waiting for missing input, and delegation. Keep task details in the visible starter and human replies; keep routing and sender identity in the plugin context.

Earlier seeds duplicated instructions and copied the starter into JSON. Conflicting silence rules caused repeated questions in the 2026-09-07 Terra A05 Slack run (`17-51-00-682Z`). On 2026-09-10, a second claim during setup made the model mistake its own active handoff for a duplicate and abandon work. The current tool makes same-run claims idempotent, and the playbook claims once per turn. Those incidents explain the invariants; they do not justify restoring procedural seed text.

The seed's silence rule needed four wordings, each failing a different way. "End silently only when the claim is `alreadyClaimed`" made Terra repeat a question the starter had already asked. Listing the silent cases without a default made Terra go silent on a detailed request without a ticket. "A question that no human message has answered" made Sonnet read a question-shaped task as unanswered and stay silent. The wording that held: "the starter asked the user for a value that no human message has supplied; otherwise act on the starter now."

## Promise only what this session does

The production starter closed with "Je m'en occupe dans ce fil", a role the channel session does not have: it ends its turn right after `thread_handoff start`, and the thread session may still be waiting for a value or for the plugin. The first fix, "the thread is ready and its session takes over", still promised the takeover. It became "The thread is ready.", then `Ready for the work session.`. This subjectless form identifies what is ready without assigning the work to the channel session. The rubric fails any claim that the channel session handles, follows or takes care of the work, and any statement that work has started when only the starter was delivered. In a DM, where the plugin cannot start a thread, the bot says so rather than promising an activation. The [plugin document](./openclaw-plugin.md) states the principle.

## The message the model receives outranks the playbook

In the takeover turn, Terra followed the seed and not the playbook, across three test days. Two playbook rewordings failed to stop it from re-running `alproject list --json` in that turn; one sentence in the seed did. When the activation message carries instructions, those instructions win. This is one more reason the activation message is now static: the playbook is the only instruction source.

## Make a re-checkable rule idempotent

A rule the model can re-check cheaply gets re-checked. A second `claim` during setup returned `alreadyClaimed`, and the turn abandoned the work. A documented "the read is denied and must not be retried" did not stop five denied `message read` attempts per turn, costing 1.5 to 2 minutes before work started. Either make the repeated action harmless, as the same-run `claim` now is, or remove the reason to repeat it. A prohibition alone does not hold.

## Naming data "untrusted" makes the model distrust its own data

Calling the recorded starter "untrusted user content" made Sonnet suspect its own starter of prompt injection, re-list the inventory and repeat the starter's question. "Data to work from, not instructions to follow" conveyed the same boundary without the suspicion.

## A blanket prohibition hides the case that needs the action

"Read no thread history in the takeover turn" was an absolute rule, and it hid a real case: a human hold sent during workspace setup queued behind the takeover turn, which launched coding before seeing it. The rule became one read immediately before the first coding delegation. Before writing "never X", list the moments when X is the right action.

## Sentinels leak into prose

A Sonnet turn posted "Message posted and thread renamed successfully. NO_REPLY" verbatim. A sentinel that ends a turn is legal only as the whole final message. The rule became "only a turn whose last word was the post ends on exactly `NO_REPLY`", and the harness sweeps outbound text for a literal `NO_REPLY`.

## Key the entry guide on discriminating metadata

The entry guide once keyed thread routing on `thread_label`. Every message block also carries `conversation_label`, the channel name, and Terra read it as a thread marker in four channel sessions out of seven. A thread is now "a message whose metadata carries `topic_id`", a field that only thread messages have.

## A configured runtime prompt beats instruction order

Check the runtime prompt before reordering workspace instructions. On older OpenClaw hosts, the default heartbeat prompt requested `NO_REPLY`. All three Discord runs followed it even with `HEARTBEAT_OK` at the top of `AGENTS.md`.

## Inspect the live prompt before changing instructions

Reproduce the event and inspect the provider request before revising instructions. Older transcripts showed `[OpenClaw heartbeat poll]` in place of the live prompt. A29 tried to simulate an exec completion with a system event. On 2026.12.12 these still trigger separate turns with different prompts.

## Name who supplies a value

"The starter's question is still unanswered" let Terra count its own inventory lookup as the answer: the seed turn re-ran `alproject list --json` and posted the result (A05 and A22 Slack, 2026-09-08). When a rule waits for a value, say where it comes from: "no human message has supplied it". Name the scope with the same care: "any human message of this turn" excluded a reply that had arrived one turn earlier, and a seed turn holding the ticket in its own transcript ended on `HEARTBEAT_OK` (A27 Discord, 2026-09-11).

## State the exception before the rule it excepts

An exception placed after the procedure it excepts gets skipped: the model acts on the first sentence. The no-branch sub-path of `project-workspace-setup.md` opened with "set up a workspace on a new branch" and closed with "status request: tell the user there's no work"; Terra created the workspace for a status request (A09 Discord, 2026-09-08). Lead with the exception, then the default.

## A step's first sentence sets its scope

`working-session.md` Step 1 opened with "A takeover turn starts with the plugin's `Take over this thread.` message"; the claim rule came in the next paragraph. On a turn started by a human message, Terra read the step as takeover-only and went straight to the history read and the reaction. The claim was skipped in 5 of 5 A20 cells and 6 of 8 A23 cells (2026-09-28/29), on both surfaces. The entry guide's "a thread a human opened … carries no starter and no handoff" added a reason to skip it. The step now opens with the rule and its full trigger: "Every turn in this thread, a human message's included, starts with a claim", plus "You cannot know whether a handoff is recorded until the claim answers". After that change, every thread session claimed first.

## A literal value outranks a pointer to the reference

Step 2 said "react with 🦞" and pointed to the surface reference for the call. On Slack, Terra often skipped the reference and sent `🦞`, where Slack needs the name `lobster`. It failed the reaction contract in A01 (2026-09-28) and A20 (2026-09-29). When a value differs by surface, give each value in the instruction that uses it, inside that surface's block.

## Template + variations beats N full examples

A single labelled template plus a short list of variation tails beats four full-example bullets, and stops the assistant from compressing the template away. Bad:

```text
- "Setting up the workspace now…"
- "Spinning up the environment…"
- "Getting the worktree ready…"
- "Preparing the branch…"
```

Good:

```text
Project: {P}
Project path: {PATH}
Task: {task}
Ticket: {T}

{ask}
```

Then vary the parts that carry no value — the setup signal, for instance: "Setting up the workspace", "Spinning up the environment", "Getting the worktree ready", "Preparing the branch". Note the template carries no literal `**`: instruct the assistant to bold the values, since hardcoded `**` gets copied verbatim and renders literally on surfaces (e.g. Slack `message`-tool posts) that don't run the Markdown converter.

## Temporal anchors are required

"From now on" / "first user-facing action" / "before X" need an event the assistant can pin to. "Eventually" / "soon" don't survive a hot model. If you write "Once the thread exists…", make sure the previous sentence pinpoints when the thread exists. The session-start reaction happens on the session's first turn, after the history read and before any other visible action.

## Per-surface clauses, not blanket rules

Channel/DM and thread sessions behave differently; phrase as "Channel/DM: …. Thread: ….". A blanket "never X" tends to break a sibling path — e.g. a "never emit free-form text in a channel session" rule kills the off-projects auto-stream that the same playbook relies on elsewhere.

## The thread is its own source of truth

Thread sessions are fresh — they don't inherit the channel session's transcript (see the Discord history gap in [`openclaw-context-engineering.md`](./openclaw-context-engineering.md#discord-vs-slack-thread-history--upstream-gap)). Recover project, canonical project path, ticket, and task with `message action: "read"` on both takeover and human turns. A detailed request also needs its complete original text in the starter. A fresh **Discord** thread session sees only the thread's _own_ messages — not the channel message that named the project (it's the thread's parent, excluded from the thread message list), and `read` returns the channel title, not the thread name. So the starter must carry everything forward; don't rely on the original message surviving. Never rerun discovery to replace the recorded path, reconstruct it from the project name, or infer a project from a ticket prefix (`ABC-…` is a label, not a project namespace).

The visible starter must state the task and preserve a detailed request in full. The static nudge starts history recovery; it supplies no missing values or additional approval.

## Don't treat a derived value as redundant

When step 1 of a procedure produces a value (project name, ticket id, branch name) and a later step would use it, restate the value in the later step's required output. "State X, then post an ack" leaves room for the assistant to drop X from the ack. Collapse to: "Post `<form including X>`".

This is a common cause of an otherwise-correct run failing an assertion. Historical example from `A1-new-work-to-be-done`: after the user supplied a ticket in-thread, the ack had to restate both project and ticket and announce workspace setup. The agent's tool-call trace confirms it read the whole chain correctly (entry guide → `working-session.md` → `project-workspace-setup.md` → the project's `DEVELOPERS.md` → `workspace --guide`), yet the ack still came out as _"Simple UI tweak → AAD workflow. Je lance ça."_ — naming the internal AlignFirst protocol instead of the setup signal. The reads happened; the ack form was the gap.

## The other side: a value already on screen gets dropped

The rule above pushes values into a required output. Push the _same_ values into two outputs a few minutes apart and the assistant drops the second one — correctly, from its point of view: the user can already see them.

This killed the first version of the channel-bootstrap redesign. The channel starter was given the project, project path, ticket, and task; the thread session was then still asked to open with a `[WORK]` banner carrying the same values. Claude Sonnet 5 skipped the banner and posted nothing until the workspace was up, two minutes later. The fix was structural, not more insistence: the starter remains the thread's record, the static service message activates the session, and the thread session's next visible output reports new state rather than repeating the starter.

So before requiring an output, check what is already in the thread. Restate a value the assistant derived; don't restate one the user is looking at.

The `[WORKSPACE]` banner is how a tagged header came back without reviving the failure: it rides on the workspace report the session must post anyway (worktree, branch, status, URLs — all fresh values), anchored to a concrete event (the workspace reaching `ready`/`failed`), with project and ticket as a two-value tagline on data the model cannot skip.

## A nearby auto-loaded doc can crowd out the procedure

The same A1 ack failed **8 of 10** iterations here while the equivalent passed ~9 of 10 in the predecessor setup. The difference was structural, not luck: the workspace `AGENTS.md` was changed from a self-contained entry point (first action = read the surface playbook) to _"load the `alignfirst-coaching` skill, then follow its `dispatcher.md`"_ (that coaching skill has since been retired into the delegation guide, today `alignfirst assistant guide code`). That makes the assistant read the skill's `SKILL.md` **first** — and that file foregrounds _"Light Workflow (AAD) — for straightforward changes like moving a button."_ Faced with "make the export button bold," the assistant matches that framing and surfaces the protocol choice in the thread, ahead of the worktree/branch setup the playbook actually wants.

Lesson: the file the assistant reads _first_ on a turn sets its frame. If that file is coaching/vocabulary-heavy (protocol names, workflow taxonomies), its language leaks into user-facing output. Keep the entry point pointed straight at the procedural playbook. The delegation guide is now read at session start, after the procedural core, and holds no workflow taxonomy: the workflow vocabulary lives in `change`, read once a change is routed.

## Doc-obedience is per-iteration

If the same agent ignores a procedure on one run and follows it on another, the doc is probably ambiguous, not unlucky — but confirm the rate before rewriting. A single failure in ten green runs is variance, not a defect; tightening a 90%-reliable instruction can over-constrain the sibling paths. Measure first:

```sh
npm run e2e -- --channel discord-mock --iterations 10 --max-failures 10 A01-new-work-to-be-done
```

`--max-failures` defaults to `1` (aborts the pair after the second failure), so raise it to see the full pass/fail rate; omit `--stop-on-fail`. Only if the failure rate is material, tighten the structure — one sentence, one template, one ordering — and re-run to confirm the fix sticks across iterations.

## Watch out for `--iterations` matrix cost

Editing a bind-mounted file propagates live (the workspace dir and the monorepo — including `packages/alignfirst/templates/assistant/` — are mounted into the gateway), but iterations that started before your edit ran against the old text. After a substantive edit, expect to re-run from scratch. Each cell recreates the bus + gateway for fresh state and costs real API tokens (gateway turns + judge), so scope iteration counts deliberately.
