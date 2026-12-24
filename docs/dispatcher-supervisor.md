---
title: Dispatcher Supervisor
summary: How `alignfirst dispatcher run` supervises a dispatcher — its turns, its events, its sessions, its log, its failed turns and its usage limits.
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

**Children.** The engine serves one run per process: it installs the signal handlers of the process and exits with the run. The supervisor therefore starts each turn, each probe and each assistant as a child process of the CLI, in its own release ([Contract between releases](cli-installation.md#contract-between-releases)). It learns what it needs from the session file that the child prints, and from the exit code.

**Identity.** The start place identifies the dispatcher, and a pid lock admits one supervisor there. The dispatcher keeps one ID across its sessions, so its watches and its assistants stay its own. The supervisor holds the activity record of the dispatcher, and `assistant tree` shows it between the turns too.

**Loop and sessions.** A loop runs from a request to an `Outcome: done`, over one or several dispatcher sessions. The supervisor opens a session as it starts, and each turn resumes it. The next turn opens a fresh one when the context has outgrown `maxContextTokens` or was compacted by the harness. No summary is carried over: the first message of the fresh session names `dispatcher status`, which gives the state and the messages of the loop.

**Events.** The end of an assistant, a watch event and a message are rows of the assistant store, pending until a turn that carried them succeeds. A turn cut short leaves them to the next one, so an event is delivered at least once.

**Queue.** A dispatcher session never starts an assistant itself. `assistant new` and `resume` check the request in its session, so the dispatcher gets a refusal at once, and queue it with its run options. The supervisor starts it within `maxParallelAssistants`, and never runs two of one assistant session together. The engine checks the options again in the child: a refusal there comes back as an event.

**End, stop and crash.** The supervisor ends on the outcome `done` or `failed` of a turn, on a [failed turn](#failed-turns) that it does not retry, or on a signal. It stops its children through the engine's own [termination](assistant-coding-sessions.md#termination). Each assistant that it interrupts leaves an event, so the next `dispatcher run` can resume it. The children are detached, so they outlive a supervisor that is killed. The next `dispatcher run` finds them through the session records and stops them before it opens a session (`crash-repair.ts`). Otherwise, two dispatchers under one ID would act on the same tickets.

A pid read from disk may belong to an unrelated process by then. `dispatcher stop` and the crash repair signal it only when the start time recorded with it proves its identity. When a start time is unknown, they refuse, and name the file or directory to delete if the process is unrelated.

## Log

`dispatcher status` gives the state of a dispatcher. Its log tells what happened. Each dispatcher session has one file, `<home>/.alignfirst/dispatcher-logs/<dispatcher>/<session>.log` (`session-log.ts`).

- **One text.** `write` (`supervisor.ts`) serves the output and the file. The stderr of a probe, or of a failed turn that has a session file, goes to the terminal alone.
- **A chain.** The last line of a file gives the reason of the end, and the path of the next file once there is one. The first line of the next file gives the path back. A supervisor that is killed closes nothing: the next `dispatcher run` notes it in the file and closes it.
- **No failure.** A log that cannot be written stops nothing. The output says so once.
- **Reasons.** The log follows the [rule of the store](#usage-limit): it quotes a usage limit, and gives the session file for any other error of a provider.
- **Retention.** The file is deleted with the row of its session, 90 days after its end.

`dispatcher logs` reads it. A dispatcher session may too, for an unexpected event of its own session or of an earlier one.

## Failed Turns

A failed turn opens a **wait**: the supervisor holds the turn back until an attempt passes, or gives up. The wait and each of its attempts are rows of the assistant store (`dispatcher_wait`, `dispatcher_attempt`). The supervisor keeps no wait in memory, and `dispatcher status` prints the rows: nothing derives a wait from the schedule or from the session records. `turn-wait.ts` holds the two schedules.

The wait of a failed turn retries it after 1, 5 and 15 minutes, while the assistants keep running. The failed turn may have acted, so the message of the retry asks for a check of the state before any action is repeated. `dispatcher send` brings the planned attempt of a wait to the present, since a message may tell that the cause is repaired. The retries end with the supervisor.

These failures get no retry, and end the supervisor:

- An expired login or a refused launch.
- A turn that a signal stopped. Someone may have meant it, and the agent of a killed turn may still run.
- A failure before the first successful turn of this `dispatcher run`. An option of the command, such as the model, is the likely cause.

## Usage Limit

A turn that ends with [`exitReason: usage_limit`](assistant-coding-sessions.md#usage-limit) opens a wait of its own cause, on the first turn too. A usage limit that refuses a retry takes over the wait of the failed turn.

**Probe.** A refused turn leaves its message in the native conversation that it resumes. Each attempt of the wait is therefore a probe, `dispatcher __probe`. It sends one short prompt through the [one-shot run](watch-architecture.md#the-judge), on the harness, the profile and the model that the next turn would get. It runs from a private directory under `<home>/.alignfirst/`, where no other user can write the project settings of the harness, with no role in its prompt and no session file, and Claude Code keeps no native session of it. The supervisor reads no quota: a reading cannot tell that a turn will pass.

| From the start of the wait | Probe |
| --- | --- |
| Up to 5 hours | Every 15 minutes |
| Up to 7 days | Every 6 hours |
| Up to 35 days | Every week, then the supervisor gives up |
| Whenever the harness announces the reset as data | One more, 2 minutes after it |

The regular probes never wait for the announced reset: the user may reset a quota by hand before it, away from the machine.

| Attempt | What follows |
| --- | --- |
| A probe passes | The turn starts at once, in the session of the dispatcher. |
| A probe is refused, or fails for another reason | The next probe of the schedule. A probe touches nothing, so a network error or an expired login holds the wait as a refusal does. |
| The turn succeeds | The wait ends. |
| The turn is refused, or fails | The next probe of the schedule. A failure that gets no retry still ends the supervisor. |

**Held runs.** A queued run that would get the blocked profile stays in the queue until a probe passes. The others start. The supervisor compares two profiles of the store: the one that a run resolves to when it is queued, and the one of the refused turn. The hold starts with the wait. A run that starts just before it is refused on its own.

**Restart.** The wait outlasts the supervisor, which leaves it open without a planned attempt. The next `dispatcher run` therefore probes at once, and keeps the schedule of the wait.

**Reasons.** Each attempt stores its exit reason. A usage limit is quoted, and no other provider error is, since it may hold a credential.

### What Restarts After the Limit

The limit usually stops every session of the account at once. Each one is resumed by the session above it:

| Session | Resumed by | What it finds |
| --- | --- | --- |
| Dispatcher | The supervisor | Its conversation, the events of the refused turn, and a message that says that the limit is lifted. |
| Assistant on a ticket | The dispatcher, for each run that ended with `usage_limit`. Its guide keys this on the sentence above. | Its conversation, its assistant ID and its watches. Its harness is a new process, so no completion of an earlier background task wakes it: the message of the dispatcher tells it to read each pending agent run. |
| Agent run | Its assistant, with `code resume` | Its conversation. The delegation guide names `usage_limit`. |

These cases do not restart by themselves:

- An assistant refused while the dispatcher is not, or refused again after its resume, such as one on another profile. No turn then says that a limit is lifted, and its failure reaches the user as a question.
- An agent refused while its assistant is not. The assistant waits for the reset by its own means.
- An agent run that outlived its assistant. Its completion wakes nobody, and it cannot be resumed while it runs.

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

On a fake harness, `test/e2e/dispatcher.test.ts` also covers a crash of the supervisor, a compaction, and the wait for a usage limit with its probes and a restart. No live run reached a limit on purpose, so what a harness does with its background tasks when a limit refuses it is unknown.

No live run covers a dispatcher with watches or on another harness.
