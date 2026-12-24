---
title: Dispatcher Supervisor
summary: How `alignfirst dispatcher run` supervises a dispatcher — its turns, its events, its sessions, its failed turns and its usage limits.
read_when:
  - changing the dispatcher supervisor, its retries or its wait for a usage limit
  - changing `dispatcher status`, the queue of a dispatcher or the crash repair
---

# Dispatcher Supervisor

A dispatcher spends most of its time waiting for assistants, answers and reviews. `alignfirst dispatcher run` (`src/dispatcher/`) is a foreground process without a model that owns these waits. It gives the dispatcher a **turn**, one run of the engine, only when events are pending.

`alignfirst dispatcher --help` gives the arguments. The dispatcher guide (`templates/assistant/playbook/dispatcher.md`) gives the work of a dispatcher. Paths are relative to `packages/alignfirst`.

```mermaid
flowchart TD
  Sup["dispatcher run (supervisor)"] -->|"spawns, message on stdin"| Turn["dispatcher __turn: one run of the engine, dispatcher role"]
  Turn -->|"assistant new / resume: a queued run"| Store[(assistant store)]
  Turn -->|"watch add / remove"| Watches[(watch records)]
  Send["dispatcher send"] -->|"a message event"| Store
  Sup -->|"reads the queue and the pending events every second"| Store
  Sup -->|spawns| Run["dispatcher __assistant: one run of the engine, on a ticket"]
  Sup -->|"polls, stores the events"| Watches
```

**Children.** The engine serves one run per process: it installs the signal handlers of the process and exits with the run. The supervisor therefore starts each turn and each assistant as a child process of the CLI, in its own release ([Contract between releases](cli-installation.md#contract-between-releases)). It learns what it needs from the session file that the child prints, and from the exit code.

**Identity.** The start place identifies the dispatcher, and a pid lock admits one supervisor there. The dispatcher keeps one ID across its sessions, so its watches and its assistants stay its own. The supervisor holds the activity record of the dispatcher, and `assistant tree` shows it between the turns too.

**Loop and sessions.** A loop runs from a request to an `Outcome: done`, over one or several dispatcher sessions. A turn resumes the open session. The next turn opens a fresh one when the context has outgrown `maxContextTokens` or was compacted by the harness. So does an attempt after a long wait for a [usage limit](#usage-limit). No summary is carried over: the first message of the fresh session names `dispatcher status`, which gives the state and the messages of the loop.

**Events.** The end of an assistant, a watch event and a message are rows of the assistant store, pending until a turn that carried them succeeds. A turn cut short leaves them to the next one, so an event is delivered at least once.

**Queue.** A dispatcher session never starts an assistant itself. `assistant new` and `resume` check the request in its session, so the dispatcher gets a refusal at once, and queue it with its run options. The supervisor starts it within `maxParallelAssistants`, and never runs two of one assistant session together. The engine checks the options again in the child: a refusal there comes back as an event.

**End, stop and crash.** The supervisor ends on the outcome `done` or `failed` of a turn, on a [failed turn](#failed-turns) that it does not retry, or on a signal. It stops its children through the engine's own [termination](assistant-coding-sessions.md#termination). Each assistant that it interrupts leaves an event, so the next `dispatcher run` can resume it. The children are detached, so they outlive a supervisor that is killed. The next `dispatcher run` finds them through the session records and stops them before it opens a session (`crash-repair.ts`). Otherwise, two dispatchers under one ID would act on the same tickets. A pid read from disk may belong to an unrelated process by then: `dispatcher stop` and the crash repair signal it only when the start time recorded with it proves its identity. When a start time is unknown, they refuse, and name the file or directory to delete if the process is unrelated.

## Failed Turns

The supervisor retries a failed turn after a wait, up to three times in a row, while the assistants keep running. A message of the user starts the retry at once, since it may tell that the cause is repaired. The failed turn may have acted, so the message of the retry asks for a check of the state before any action is repeated. The supervisor keeps the retry in memory, and counts from its start. `dispatcher status` therefore derives the retry from the session records of the turns that began after the supervisor did (`turn-retry.ts`).

These failures get no retry:

- An expired login or a refused launch.
- A turn that a signal stopped. Someone may have meant it, and the agent of a killed turn may still run.
- A failure before the first successful turn of this `dispatcher run`. An option of the command, such as the model, is the likely cause.

## Usage Limit

A turn that ends with [`exitReason: usage_limit`](assistant-coding-sessions.md#usage-limit) opens a wait, on the first turn too. The turn itself is the probe, and the supervisor reads no quota: a reading cannot tell that a turn will pass. The attempts of the wait are not counted among the three retries, and another failure between two refusals does not start it again.

| From the first refusal | Attempt |
| --- | --- |
| Up to 5 hours | Every 15 minutes |
| Up to 7 days | Every 6 hours |
| Up to 35 days | Every week, then the supervisor ends |
| Whenever the harness announces the reset as data | One more, 2 minutes after it |

The regular attempts never wait for the announced reset: the user may reset a quota by hand before it, away from the machine. A message starts an attempt at once.

Each refused attempt leaves the message of the turn in the native conversation that it resumes. After an hour of wait, the next attempt therefore opens a fresh session. A session without a successful turn has no conversation to resume: each of its attempts starts a new one. The conversation of the attempt that passes therefore holds one message.

The message of the turn that follows a wait says that the limit is lifted. The dispatcher guide keys on that sentence the resume of the assistant runs that the limit stopped. The supervisor holds no run back. An assistant on another profile than the dispatcher may be refused again: its failure then reaches the user as a question.

## Dispatching Across Projects

The assistants of a dispatcher all start in its start place, and the message of each names the project of its ticket. The engine adds the companion directory of the start place to the sandbox of the harness, and nothing for another project (`sandboxDirectories`, `src/code/code-cli.ts`). Under Pi or with `skipPermissions`, nothing is restricted. A harness in its normal permission mode may refuse a write in another project.

The feedback stops at the start place. A machine may serve several organizations, and a dispatcher publishes the pending feedback in the tracker of one. The working directory of an assistant is the start place whatever its ticket, so `feedback add` requires the project of each report in `--project`. An entry belongs to the project of its first report, which wrote its title and body. A dispatcher session reads the entries of its start place alone, and only the date of a report from elsewhere (`readerProject`, `src/feedback/feedback-cli.ts`). The other entries stay pending.

## Live Evidence

The dispatcher was run by hand on scratch projects, with its own sessions on Claude Sonnet. Every loop below ended with `Outcome: done`:

| Harness | Date | Scenario | Result |
| --- | --- | --- | --- |
| `claude` 2.1.358 | 2026-12-24 | Two tickets, `maxParallelAssistants: 1`, a `dispatcher send` during the run | Five turns in one session. The assistants ran one after the other, and the next turn received the message. |
| `claude` 2.1.358 | 2026-12-24 | `dispatcher stop` during an assistant run, then `dispatcher run`, twice | No process was left. The next session resumed the interrupted assistant session. |
| `claude` 2.1.358 | 2026-12-24 | `maxContextTokens: 1`, an assistant queued with `--model haiku` | Three sessions. The second found the state of the loop through `dispatcher status`. The assistant was launched with that model. |

On a fake harness, `test/e2e/dispatcher.test.ts` also covers a crash of the supervisor, a compaction and the wait for a usage limit. No live run reached a limit on purpose.

No live run covers a dispatcher with watches or on another harness.
