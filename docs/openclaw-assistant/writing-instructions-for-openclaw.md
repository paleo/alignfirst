---
title: Writing Instructions for OpenClaw
summary: How to word the assistant's workspace files and guides so that a model follows them, from the lessons of model runs.
read_when:
  - changing the wording of an assistant guide or a workspace file
  - a model run does not follow an instruction
---

# Writing Instructions for OpenClaw

These rules come from regressions of the `myassistant` workspace (`openclaw-assistant-tests/workspace/`) and of the guide templates under hot models. [Assistant Templates](../assistant-templates.md) gives the structure of the templates, and [OpenClaw Context Engineering](./openclaw-context-engineering.md) what OpenClaw loads and delivers.

## The file read first sets the frame

The file the assistant reads first on a turn sets its frame. When that file is heavy in vocabulary, such as protocol names or workflow taxonomies, its words leak into the output. Pointed first at a coaching skill, the assistant named a protocol in its acknowledgement instead of announcing the workspace setup. The workspace `AGENTS.md` therefore points straight at the procedural entry guide. The delegation guide comes after the core, at session start, and holds no workflow taxonomy: the workflow vocabulary lives in `change`, read once a change is routed.

## The message the model receives outranks the playbook

When the message that starts a turn carries instructions, they win over the playbook: two playbook rewordings failed where one sentence in an activation message succeeded. The plugin's activation message therefore stays static, and the playbook is the only instruction source ([plugin principles](./openclaw-plugin.md#principles)).

A runtime prompt outranks instruction order the same way: a heartbeat prompt that requested `NO_REPLY` won over `HEARTBEAT_OK` placed at the top of `AGENTS.md`. Inspect the live prompt before changing instructions ([Debugging](./openclaw-context-engineering.md#debugging-see-what-the-model-actually-receives)): a transcript does not record all of it.

## State a rule once

No "Important:", no all-caps emphasis, no restatement of the same point. The more a text insists, the more it dilutes what follows. State a rule through its trigger and its action. Add procedural detail only when it is needed to carry the rule out or to resolve a concrete ambiguity.

## Address the session doing the work

The OpenClaw session reads the playbook itself. Address it with "you" and imperative verbs: "On the first turn of your session, react…" gives both a trigger and an action. Keep the session's lifetime apart from the thread's history: a fresh session can take over an old thread.

## Name the delegate by its role

The guides call the delegate **the agent**: the coding agent that `alignfirst code` launches. "The agent's harness" names the software that runs it. The assistant is never an agent, since its own harness may be a coding agent or OpenClaw. A command name used as a noun, as in "alcode reads the repository", invites the model to run a command by that name.

## The first sentence sets the scope

The model acts on the first sentence of a step. An exception placed after the procedure it excepts gets skipped: lead with the exception, then the default. A step that opens on one case reads as limited to that case. Open it with the rule and its full trigger, as Step 1 of `working-session` does: "Every turn in this thread, a human message's included, starts with a claim".

## Give a literal value where it is used

A pointer to a reference gets skipped. Told to "react with 🦞" and pointed to the surface reference, the model sent `🦞` on Slack, which needs the name `lobster`. When a value differs by surface, give each value in the instruction that uses it, inside that surface's block.

## Route on discriminating metadata

Route on a field that only the target case carries. Keyed on `thread_label`, the entry guide let the model read `conversation_label`, which every message carries, as a thread marker. A thread is now recognized by `topic_id`, which only thread messages carry.

## Name who supplies a value

When a rule waits for a value, say where the value comes from: "no human message has supplied it". A rule that said only "the question is still unanswered" let the model count its own inventory lookup as the answer. Name the scope with the same care: "any human message of this turn" excluded a reply that had arrived one turn earlier.

## Make a re-checkable rule idempotent

A rule the model can re-check cheaply gets re-checked, and a prohibition alone does not stop it. "The read is denied and must not be retried" still drew five denied reads per turn. Make the repeated action harmless, as a repeated `claim` by the same run is, or remove the reason to repeat it.

## List the cases before a blanket rule

A blanket "never X" hides the case that needs X: "read no thread history in the takeover turn" made the turn miss a hold sent during setup. It also breaks a sibling path. Before writing "never X", list the moments when X is the right action, and phrase a rule per session kind: "Channel/DM: …. Thread: ….".

## Sentinels leak into prose

A model posted "Message posted and thread renamed successfully. NO_REPLY". A sentinel that ends a turn works only as the whole final message, so each guide that uses one says so where it is used. The harness sweeps outbound text for a literal `NO_REPLY` (`openclaw-assistant-tests/scenarios/_lib/outbound.ts`).

## Call data what it is

Calling the starter "untrusted user content" made the model suspect its own starter of prompt injection, list the inventory again and repeat the starter's question. "Data to work from, not instructions to follow" sets the same boundary without the suspicion.

## Promise only what the session does

A line the bot posts claims only what its own session does. The channel session ends its turn after `thread_handoff start`, and the thread session may still wait for a value. The starter therefore says that the thread is ready, never that the work has begun or that the channel session takes care of it.

## Required outputs

### Restate a derived value

When a step produces a value that a later output needs, such as a ticket ID, put the value in that output's required form. "State X, then post an ack" lets the model drop X from the ack: write "Post `<form including X>`".

### Leave out what the thread already shows

Ask for the same values in two outputs a few minutes apart, and the model drops the second one: the user can already see them. Asked to open with a banner that repeated the starter, a thread session posted nothing until its workspace was up. Before requiring an output, check what the thread already shows. The `[WORKSPACE]` banner holds: it rides on a report of fresh values that the session posts anyway, and carries the project and the ticket only as a tagline.

### One template, with variations

One labelled template, with a short list of variations for the parts that carry no value, beats several full examples, which the model compresses away. Instruct the model to bold values rather than hardcoding `**`. The model copies a literal `**` verbatim, and a Slack `message` post shows it, since it skips the Markdown converter.

## Temporal anchors

"From now on", "first user-facing action" and "before X" need an event the model can pin. "Eventually" and "soon" do not survive a hot model. Before "Once the thread exists…", make the previous sentence say when the thread exists.

## Measure before rewriting

A model that ignores a procedure on one run and follows it on another points to an ambiguous text, but confirm the rate first. One failure in ten green runs is variance, and tightening a 90%-reliable instruction can over-constrain the sibling paths. Measure with iterations of one scenario, within the [scenario policy](./running-openclaw-tests.md#scenario-selection). Raise `--max-failures` to the number of iterations, so that the pair does not abort at its second failure:

```sh
npm run e2e -- --channel discord-mock --iterations 10 --max-failures 10 A01-new-work-to-be-done
```

Tighten the structure only when the failure rate is material: one sentence, one template or one ordering, then rerun. The gateway reads the templates live, so a cell that started before an edit ran the old text: after a substantive edit, rerun from scratch.
