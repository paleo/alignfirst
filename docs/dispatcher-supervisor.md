---
title: Dispatcher Supervisor
summary: How `alignfirst dispatcher run` supervises a dispatcher — its turns, its events, its sessions and its log.
read_when:
  - changing the dispatcher supervisor or its log
  - changing `dispatcher status`, the queue of a dispatcher or the crash repair
---

# Dispatcher Supervisor

A dispatcher spends most of its time waiting for assistants, answers and reviews. `alignfirst dispatcher run` (`src/dispatcher/`) is a foreground process without a model that owns these waits. It gives the dispatcher a **turn**, one run of the engine, only when events are pending or messages wait.

`alignfirst dispatcher --help` gives the arguments. The dispatcher guide (`templates/assistant/playbook/dispatcher.md`) gives the work of a dispatcher. Paths are relative to `packages/alignfirst`.

```mermaid
flowchart TD
  Sup["dispatcher run (supervisor)"] -->|"spawns, message on stdin"| Turn["dispatcher __turn: one run of the engine, dispatcher role"]
  Turn -->|"assistant new / resume: a queued run"| Store[(assistant store)]
  Turn -->|"watch add / remove"| Watches[(watch records)]
  Send["message send"] -->|"a message in the inbox"| Store
  Sup -->|"reads the queue and the pending events every second"| Store
  Sup -->|spawns| Run["dispatcher __assistant: one run of the engine, on a ticket"]
  Sup -->|"polls, stores the events"| Watches
```

**Children.** The engine serves one run per process: it installs the signal handlers of the process and exits with the run. The supervisor therefore starts each turn, each probe and each assistant as a child process of the CLI, in its own release ([Contract between releases](cli-installation.md#contract-between-releases)). A turn and an assistant print their session file, and a probe a JSON line. The supervisor learns the rest from the exit code.

**Identity.** The start place identifies the dispatcher, and a pid lock admits one supervisor there [per AlignFirst home](alignfirst-home.md#limits). The dispatcher keeps one ID across its sessions, so its watches and its assistants stay its own. The supervisor holds the activity record of the dispatcher, and `assistant tree` shows it between the turns too.

**Loop and sessions.** A loop runs from a request to an `Outcome: done`, over one or several dispatcher sessions. The supervisor opens a session as it starts, and each turn resumes it. The next turn opens a fresh one when the context has outgrown `maxContextTokens` or was compacted by the harness. No summary is carried over: the first message of the fresh session names `dispatcher status`, which gives the state and the messages of the loop.

**Events.** The end of an assistant, a watch event and a message are rows of the assistant store, pending until a turn that carried them succeeds. A turn cut short leaves them to the next one, so an event is delivered at least once.

**Inbox.** A message to the dispatcher waits in the [inbox](assistant-messages.md) until a turn starts. Its sender may still cancel it there, for instance while a wait holds the turn. The turn takes it as an event, and marks it read once it has succeeded (`takeInbox`, `dispatcher-store.ts`). `dispatcher send` is a shortcut of `message send`. The closure of a discussion opens no turn: the next turn carries it as an event.

**Last run.** An event may thus come back after the dispatcher acted on it, for instance after it queued a resume. Its guide therefore handles the event of a run only when that run is the last of its ticket. `dispatcher status` gives that run with its number and its queue time. The queue time also bounds the dispatcher's read of the ticket's comments, and the event of a run that ended gives it. The start time would bound it too late: a run may wait in the queue for a slot while its assistant reads nothing. A run that a usage limit returns to the queue keeps its row and its queue time, so the bound still covers its first attempt.

**Comments.** The dispatcher watches each ticket from its claim, and sends a comment posted during a run to the assistant as a [message](assistant-messages.md). It gives the message 60 days, more than its [longest wait](dispatcher-waits.md#giving-up), so that none lets it expire unread. A comment never depends on the inbox alone: every resume message ends by sending the assistant to the comments that it has not read. At the end of a run that left messages unread, the guide adds the URL of each comment of that run that the report ignores. A run that an interruption cut short has no report: the comments relayed to it rest on the ending of the resume message.

**Unread messages.** A run may end before its assistant reads a message. A run that ended with a session therefore keeps its assistant ID, and `dispatcher status` counts the messages that wait unread for it. It counts when it is read: a count written into the event of the end would miss a message stored meanwhile. The guide resumes the assistant, which reads its own inbox.

**A missed check.** Every resume message asks for a check of the inbox, the restart after a usage limit included, and a check prints every message that waits. A message that already waited when the run started therefore shows a check that failed or was not made. The status counts those apart. When no other message waits, the guide queues no resume, which would leave them unread again, and the run goes on to its outcome.

**Queue.** A dispatcher session never starts an assistant itself. `assistant new` and `resume` check the request in its session, so the dispatcher gets a refusal at once, and queue it with its run options. The supervisor starts it within `maxParallelAssistants`, and never runs two of one assistant session together. The engine checks the options again in the child: a refusal there comes back as an event.

**End, stop and crash.** The supervisor ends on the outcome `done` or `failed` of a turn, on a [failed turn](dispatcher-waits.md) that it does not retry, or on a signal. It stops its children through the engine's own [termination](assistant-coding-sessions.md#termination). Each assistant that it interrupts leaves an event, so the next `dispatcher run` can resume it. The children are detached, so they outlive a supervisor that is killed. The next `dispatcher run` finds them through the session records and stops them before it opens a session (`crash-repair.ts`). Otherwise, two dispatchers under one ID would act on the same tickets.

A pid read from disk may belong to an unrelated process by then. `dispatcher stop` and the crash repair signal it only when the start time recorded with it proves its identity. When a start time is unknown, they refuse, and name the file or directory to delete if the process is unrelated.

**Closed terminal.** `SIGHUP` stops the supervisor as Ctrl+C does. `nohup` does not prevent it, since the supervisor handles the signal. A long run belongs in a service, such as a systemd unit with `--profile`, or in `tmux`.

## Log

`dispatcher status` gives the state of a dispatcher. Its log tells what happened. Each dispatcher session has one file in the AlignFirst home, `dispatcher-logs/<dispatcher>/<session>.log` (`session-log.ts`).

- **One text.** `write` (`supervisor.ts`) serves the output and the file. The stderr of a child that reached its provider goes to the terminal alone.
- **A chain.** The last line of a file gives the reason of the end, and the path of the next file once there is one. The first line of the next file gives the path back. A supervisor that is killed closes nothing: the next `dispatcher run` notes it in the file and closes it.
- **Best effort.** A log that cannot be written stops nothing. The output says so once.
- **Reasons.** The log follows the [rule of the store](dispatcher-waits.md#usage-limit): it quotes a usage limit, and gives the session file for any other error of a provider.
- **Retention.** The file is deleted with the row of its session, 90 days after its end.

`dispatcher logs` reads it. A dispatcher session may too, for an unexpected event of its own session or of an earlier one.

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

A usage limit was simulated by hand on 2026-12-25, on the commit `2f06c270`, with real sessions of `claude` 2.1.358 behind a wrapper that refuses the requests of a model while a flag is up. Each loop ended with `Outcome: done`, without a command and without repeated work:

| Scenario | Result |
| --- | --- |
| A limit on two assistants and an agent run | Both runs returned to the queue under their own numbers. After the probe that follows the announced reset, each assistant resumed its session, and one resumed its agent. |
| A limit on the model of one assistant alone | The other assistant and the turns of the dispatcher went on. The held run resumed after the probe. |
| A second limit right after an unlock, on an assistant then on a turn | The first wait ended at the probe that passed. The refusal opened a second wait, with a fresh schedule. |
| `SIGKILL` of the supervisor during a wait | The next `dispatcher run` probed at once and kept the schedule. Each of the two held runs resumed once. |
| A terminal closed during a wait | The supervisor stopped and left no process. The wait stayed open, and the next `dispatcher run` probed at once. |

Earlier commits ran scenarios that this one does not repeat. On `fc86217e`: two limits at once, a run refused at its launch, a reset by hand during the wait, a probe that cannot start until the settings are repaired, and a turn that fails right after a probe that passed. On `7dcb4517`: a `SIGKILL` of the supervisor right before a refusal, after which the crash repair queued the refused run again.

On a fake harness, `test/e2e/dispatcher.test.ts` also covers a crash of the supervisor, a compaction and the [waits](dispatcher-waits.md). One turn met a real limit, the 5-hour one of Claude Code 2.1.358, on the commit `fc86217e`. Refused before any response, it was recorded with `exitReason: usage_limit`, the announced reset and no context size, and it opened the wait of its pair. The test stopped there. No live run shows a restart after a real limit, nor what a harness does with its background tasks when a limit refuses it.

No live run covers a dispatcher with watches or on another harness.
