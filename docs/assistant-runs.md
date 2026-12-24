---
title: Assistant Runs
summary: How the CLI runs non-interactive assistants, how `alignfirst dispatcher run` supervises a dispatcher, and how the CLI tells the role of a session.
read_when:
  - changing non-interactive assistants, the dispatcher supervisor or the role of a session
  - changing the caller identity, the live registry or `assistant tree`
---

# Assistant Runs

`assistant new`, `resume` and `status` run the engine of `alignfirst code` with the role `assistant` (`src/code/run-role.ts`). One engine serves both roles: the adapters, the profiles, the models, the environment, the session file, the termination, the authentication failure and the work-files gate. See [Coding Sessions](assistant-coding-sessions.md).

`alignfirst assistant --help` and `alignfirst dispatcher --help` give the arguments. The dispatcher guide (`templates/assistant/playbook/dispatcher.md`) gives the work of a dispatcher. Paths are relative to `packages/alignfirst`.

## The Two Roles

The role changes these parts of a run:

| Part | `agent` | `assistant` |
| --- | --- | --- |
| Required environment layer | `ALIGNFIRST_DELEGATED_AGENT=1` | `ALIGNFIRST_ASSISTANT_ID=<id>`, and `ALIGNFIRST_DISPATCHER=1` for a turn of the dispatcher supervisor |
| Profile | `--profile`, the project registry selection, the recorded profile, then the assistant's profile and its `defaultAgentProfile` | `--profile`, the recorded profile, then the caller's own profile without its `defaultAgentProfile`, else the built-ins of the caller's harness |
| Harness | Any | Any but `codex` |
| Ticket | `--ticket`, inferred from the message, or a side ticket; an optional protocol and catch-up | `--ticket`, or the recorded one; no protocol, no catch-up |
| Prompt | The project context, then the message | A run context, then the message |
| Session file | `<stamp>.md` | `<stamp>.assistant.md` |

A resume restores the assistant ID from the latest record of the session, so the assistant keeps the watches its ID owns. The supervisor alone gives the dispatcher role, in-process (`SupervisedLaunch`). No argument and no variable of the caller gives it, and `assistant resume` refuses the session of a dispatcher.

A `codex` profile fails for an assistant: `codex exec` exits when its turn ends, which kills the background runs an assistant depends on. The other harnesses keep the session alive while its background work runs: see [Coding Agents](assistant-coding-sessions.md#coding-agents).

The run context tells a new assistant that it runs non-interactively, that its final message is its report to whoever started it, and to follow `alignfirst assistant guide`. It tells a dispatcher that it works in turns.

Each group reads the records of its own role, and a session of the other role fails with the name of the command that serves it. Older releases take the newest `<stamp>.md` as the latest agent run. The `.assistant` infix keeps an assistant run out of that lookup, also on another machine that shares the work files.

## The Role of a Session

The CLI knows the role of a non-interactive run from its environment. It keeps no record of the role of a caller, and `assistant guide` has no option for it.

| Caller | `assistant new`, `resume` | `dispatcher run`, `stop`, `send` | `dispatcher status`, `stats` | Known from |
| --- | --- | --- | --- | --- |
| Dispatcher session | Queued | Refused | Served | `ALIGNFIRST_DISPATCHER=1` |
| Another non-interactive assistant | Refused | Refused | Refused | `ALIGNFIRST_ASSISTANT_ID` alone |
| Interactive coding-agent session, terminal, cron | Run | Served | Served | No role variable |
| Delegated coding agent | Refused | Refused | Refused | `ALIGNFIRST_DELEGATED_AGENT=1` |
| OpenClaw session | Refused | `run` refused | Served | The `openclaw` harness |

`main` applies the guards of `src/delegated-agent.ts` before it parses the arguments. A help request passes all of them but `assertNotDelegatedAgent`. The guides each caller gets are in ["Entry guide, playbook, entry topics"](assistant-templates.md#entry-guide-playbook-entry-topics).

## The Dispatcher Supervisor

A dispatcher spends most of its time waiting for assistants, answers and reviews. `alignfirst dispatcher run` (`src/dispatcher/`) is a foreground process without a model that owns these waits. It gives the dispatcher a **turn**, one run of the engine, only when events are pending.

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

**Loop and sessions.** A loop runs from a request to an `Outcome: done`, over one or several dispatcher sessions. A turn resumes the open session. When its context has outgrown `maxContextTokens`, or was compacted by the harness, the next turn opens a fresh one. No summary is carried over: the first message of the fresh session names `dispatcher status`, which gives the state and the messages of the loop.

**Events.** The end of an assistant, a watch event and a message are rows of the assistant store, pending until a turn that carried them succeeds. A turn cut short leaves them to the next one, so an event is delivered at least once.

**Failed turn.** The supervisor retries a failed turn after a wait, up to three times in a row, while the assistants keep running. A message of the user starts the retry at once, since it may tell that the cause is repaired. The failed turn may have acted, so the message of the retry asks for a check of the state before any action is repeated. The supervisor keeps the retry in memory, so `dispatcher status` derives it from the session records of the turns (`turn-retry.ts`).

These failures get no retry:

- An expired login or a refused launch.
- A turn that a signal stopped. Someone may have meant it, and the agent of a killed turn may still run.
- A failure before the first successful turn of this `dispatcher run`. An option of the command, such as the model, is the likely cause.

**Queue.** A dispatcher session never starts an assistant itself. `assistant new` and `resume` check the request in its session, so the dispatcher gets a refusal at once, and queue it with its run options. The supervisor starts it within `maxParallelAssistants`, and never runs two of one assistant session together. The engine checks the options again in the child: a refusal there comes back as an event.

**End, stop and crash.** The supervisor ends on the outcome `done` or `failed` of a turn, on a failed turn that it does not retry, or on a signal. It stops its children through the engine's own [termination](assistant-coding-sessions.md#termination). Each assistant that it interrupts leaves an event, so the next `dispatcher run` can resume it. The children are detached, so they outlive a supervisor that is killed. The next `dispatcher run` finds them through the session records and stops them before it opens a session (`crash-repair.ts`). Otherwise, two dispatchers under one ID would act on the same tickets. A pid read from disk may belong to an unrelated process by then: `dispatcher stop` and the crash repair signal it only when the start time recorded with it proves its identity. When a start time is unknown, they refuse, and name the file or directory to delete if the process is unrelated.

## Dispatching Across Projects

The assistants of a dispatcher all start in its start place, and the message of each names the project of its ticket. The engine adds the companion directory of the start place to the sandbox of the harness, and nothing for another project (`sandboxDirectories`, `src/code/code-cli.ts`). Under Pi or with `skipPermissions`, nothing is restricted. A harness in its normal permission mode may refuse a write in another project.

The feedback stops at the start place. A machine may serve several organizations, and a dispatcher publishes the pending feedback in the tracker of one. The working directory of an assistant is the start place whatever its ticket, so `feedback add` requires the project of each report in `--project`. An entry belongs to the project of its first report, which wrote its title and body. A dispatcher session reads the entries of its start place alone, and only the date of a report from elsewhere (`readerProject`, `src/feedback/feedback-cli.ts`). The other entries stay pending.

## Caller Identity

`resolveCallerIdentity` (`src/caller-identity.ts`) names the session that calls the CLI: `assistant:<id>` for a non-interactive assistant, else the session ID of the single detected harness. A plain terminal, OpenClaw, or several detected harnesses give no identity. Runs and watches record this key as their `owner`.

A delegated agent gets its own identity from its own harness session, since the session variables are stripped from its environment.

## Live Registry

`src/activity.ts` keeps one record per long command running on the machine, under `<home>/.alignfirst/activity/`: the runs of `code` and `assistant`, the dispatcher supervisor and `watch next`. The registry is best-effort, so it never blocks, fails or alters a run. A reader deletes a record whose process is conclusively gone, with the probe that seals stale session files.

`alignfirst assistant tree` (`src/assistant/tree.ts`) builds, from these records and the stored watches, the tree of the assistants that a caller started. Each assistant hangs under the owner that started it. The tree counts only what the CLI launched: a harness's native subagents and background commands are invisible to it.

## Live Evidence

`scripts/assistant-live-acceptance.mjs` runs real non-interactive assistants; [Live acceptance](pi-extensions.md#live-acceptance) gives its use and its scenarios. Its latest valid runs:

| Harness | Date | Scenario | Result |
| --- | --- | --- | --- |
| `agy` 1.5.29 | 2026-12-11 | `watch`, with `--dangerously-skip-permissions` | Done after 2h2m, woken three times, the second after a wait of 2 hours. The single `result` joins the messages of every turn without a separator. |
| `pi` 1.10.0 | 2026-12-13 | `watch` | The eight checks passed after 2h2m: three wake turns, four results in the record. |

The script runs left no watch and no activity record behind. A `question` run passed on 2026-12-12 on `pi` 1.10.0, before the scenario changed to questions left in the report: its current version has no live run.

The dispatcher was run by hand on scratch projects, with its own sessions on Claude Sonnet. Every loop below ended with `Outcome: done`:

| Harness | Date | Scenario | Result |
| --- | --- | --- | --- |
| `claude` 2.1.358 | 2026-12-24 | Two tickets, `maxParallelAssistants: 1`, a `dispatcher send` during the run | Five turns in one session. The assistants ran one after the other, and the next turn received the message. |
| `claude` 2.1.358 | 2026-12-24 | `dispatcher stop` during an assistant run, then `dispatcher run`, twice | No process was left. The next session resumed the interrupted assistant session. |
| `claude` 2.1.358 | 2026-12-24 | `maxContextTokens: 1`, an assistant queued with `--model haiku` | Three sessions. The second found the state of the loop through `dispatcher status`. The assistant was launched with that model. |

On a fake harness, `test/e2e/dispatcher.test.ts` also covers a crash of the supervisor and a compaction.

No live run covers a dispatcher with watches or on another harness, an assistant on Grok Build, an `agy` assistant in its sandboxed mode, or an `agy` resume.
