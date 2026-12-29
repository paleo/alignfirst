---
title: Assistant Runs
summary: How the CLI runs non-interactive assistants, and how it tells the role of a session.
read_when:
  - changing non-interactive assistants or the role of a session
  - changing the caller identity, the live registry or `assistant tree`
---

# Assistant Runs

`assistant new`, `resume` and `status` run the engine of `alignfirst code` with the role `assistant` (`src/code/run-role.ts`). One engine serves both roles: the adapters, the profiles, the models, the environment, the session file, the termination, the authentication failure and the work-files gate. See [Coding Sessions](assistant-coding-sessions.md).

`alignfirst assistant --help` gives the arguments. [Dispatcher Supervisor](dispatcher-supervisor.md) holds `alignfirst dispatcher run`. Paths are relative to `packages/alignfirst`.

## The Two Roles

The role changes these parts of a run:

| Part | `agent` | `assistant` |
| --- | --- | --- |
| Required environment layer | `ALIGNFIRST_DELEGATED_AGENT=1` and `ALIGNFIRST_AGENT_ID=<id>` | `ALIGNFIRST_ASSISTANT_ID=<id>`. The dispatcher supervisor adds `ALIGNFIRST_DISPATCHER=1` for a turn, and `ALIGNFIRST_DISPATCHED=1` for an assistant on a ticket |
| Profile | `--profile`, the project registry selection, the recorded profile, then the assistant's profile and its `defaultAgentProfile` | `--profile`, the recorded profile, then the caller's own profile without its `defaultAgentProfile`, else the built-ins of the caller's harness |
| Harness | Any | Any but `codex` |
| Ticket | `--ticket`, inferred from the message, or a side ticket; an optional protocol and catch-up | `--ticket`, or the recorded one; no protocol, no catch-up |
| Prompt | The project context, then the message. When its launcher has awareness, a run context names `message check` | A run context, then the message |
| Session file | `<stamp>.md` | `<stamp>.assistant.md` |

A resume restores the ID of the session, assistant or agent, from its latest record. The session thus keeps its address and the watches its ID owns. The supervisor alone gives the dispatcher role, in-process (`SupervisedLaunch`). No argument and no variable of the caller gives it, and `assistant resume` refuses the session of a dispatcher.

A `codex` profile fails for an assistant: `codex exec` exits when its turn ends, which kills the background runs an assistant depends on. The other harnesses keep the session alive while its background work runs: see [Coding Agents](assistant-coding-sessions.md#coding-agents).

The run context tells a new assistant that it runs non-interactively, that its final message is its report to whoever started it, and to follow `alignfirst assistant guide`. It tells a dispatcher that it works in turns. A resumed assistant has no run context, with one exception: a session that a dispatcher ran, resumed outside its supervisor. It does not read its guide again, so its prompt says that nobody sends it the comments of its ticket.

Each group reads the records of its own role, and a session of the other role fails with the name of the command that serves it. Older releases take the newest `<stamp>.md` as the latest agent run. The `.assistant` infix keeps an assistant run out of that lookup, also on another machine that shares the work files.

## The Role of a Session

The CLI knows the role of a non-interactive run from its environment. It keeps no record of the role of a caller, and `assistant guide` has no option for it.

| Caller | `assistant new`, `resume` | `dispatcher run`, `stop`, `send` | `dispatcher status`, `stats`, `logs` | Known from |
| --- | --- | --- | --- | --- |
| Dispatcher session | Queued | Refused | Served | `ALIGNFIRST_DISPATCHER=1` |
| Another non-interactive assistant | Refused | Refused | Refused | `ALIGNFIRST_ASSISTANT_ID`, without `ALIGNFIRST_DISPATCHER=1` |
| Interactive coding-agent session, terminal, cron | Run | Served | Served | No role variable |
| Delegated coding agent | Refused | Refused | Refused | `ALIGNFIRST_DELEGATED_AGENT=1` |
| OpenClaw session | Refused | `run` refused | Served | The `openclaw` harness |

An interactive coding-agent session hands tickets over: it starts an assistant for a ticket. Each run lives in the background of the session that launched it, and its end wakes that session. The end of a background command does not wake an interactive Codex session, so the guides leave it out: see [Live Evidence](#live-evidence).

Every caller may run the `message` commands. `message check` is refused to a dispatcher session, and `assistant awareness` to a delegated agent: [How Each Session Reads Its Messages](assistant-messages.md#how-each-session-reads-its-messages) gives the reason.

`main` applies the guards of `src/delegated-agent.ts` before it parses the arguments. A help request passes all of them but `assertNotDelegatedAgent`. The guides each caller gets are in ["Entry guide, playbook, entry topics"](assistant-templates.md#entry-guide-playbook-entry-topics).

## Caller Identity

`resolveCallerIdentity` (`src/caller-identity.ts`) names the session that calls the CLI. It gives `assistant:<id>` for a non-interactive assistant, `agent:<id>` for an agent that `alignfirst code` launched, else the session ID of the single detected harness. A plain terminal, OpenClaw, or several detected harnesses give no identity. Runs and watches record this key as their `owner`, and a message takes it as its [address](assistant-messages.md#addresses).

## Live Registry

`src/activity.ts` keeps one record per running long command, under `activity/` in the [AlignFirst home](alignfirst-home.md): the runs of `code` and `assistant`, the dispatcher supervisor and `watch next`. A record of a run carries its assistant ID or its agent ID, where `message send` finds a running session. The registry is best-effort, so it never blocks, fails or alters a run. A reader deletes a record whose process is conclusively gone, with the probe that seals stale session files.

`alignfirst assistant tree` (`src/assistant/tree.ts`) builds, from these records and the stored watches, the tree of the assistants that a caller started. Each assistant hangs under the owner that started it. The tree counts only what the CLI launched: a harness's native subagents and background commands are invisible to it.

## Live Evidence

`scripts/assistant-live-acceptance.mjs` runs real non-interactive assistants; [Live acceptance](pi-extensions.md#live-acceptance) gives its use and its scenarios. Its latest valid runs:

| Harness | Date | Scenario | Result |
| --- | --- | --- | --- |
| `agy` 1.5.29 | 2026-12-11 | `watch`, with `--dangerously-skip-permissions` | Done after 2h2m, woken three times, the second after a wait of 2 hours. The single `result` joins the messages of every turn without a separator. |
| `pi` 1.10.0 | 2026-12-13 | `watch` | The eight checks passed after 2h2m: three wake turns, four results in the record. |
| `pi` 1.11.0 | 2026-12-26 | `question` | The ten checks passed after 1m4s: two assistants ended waiting for an answer, and the second, resumed with the answer, ended done. |

The script runs left no watch and no activity record behind.

A check of 2026-12-28, with `codex-cli` 0.180.0, covers an interactive Codex session. It kept a background command alive after its turn. The end of the command woke the idle session only when the launch line ended with `codex queue`.

The `question` run covers two questions: a missing ticket ID, and one that the project's instructions require. No live run covers an assistant on Grok Build, an `agy` assistant in its sandboxed mode, an `agy` resume, or an assistant that relays a product question of its agent. [Dispatcher Supervisor](dispatcher-supervisor.md#live-evidence) holds the runs of a dispatcher.
