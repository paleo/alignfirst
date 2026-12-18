---
title: Assistant Runs
summary: How `alignfirst assistant new|resume|status|tree` run non-interactive assistants and dispatchers, and how the CLI tells the role of a session.
read_when:
  - changing non-interactive assistants, the dispatcher or the role of a session
  - changing the caller identity, the live registry or `assistant tree`
---

# Assistant Runs

`assistant new`, `resume` and `status` run the engine of `alignfirst code` with the role `assistant` (`src/code/run-role.ts`). One engine serves both roles: the adapters, the profiles, the models, the environment, the session file, the termination, the authentication failure and the work-files gate. See [Coding Sessions](assistant-coding-sessions.md).

`alignfirst assistant --help` gives the arguments. The dispatcher guide (`templates/assistant/playbook/dispatcher.md`) gives the work of a dispatcher. Paths are relative to `packages/alignfirst`.

## The Two Roles

The role changes these parts of a run:

| Part | `agent` | `assistant` |
| --- | --- | --- |
| Required environment layer | `ALIGNFIRST_DELEGATED_AGENT=1` | `ALIGNFIRST_ASSISTANT_ID=<id>`, and `ALIGNFIRST_DISPATCHER=1` for a dispatcher |
| Profile | `--profile`, the project registry selection, the recorded profile, then the assistant's profile and its `defaultAgentProfile` | `--profile`, the recorded profile, then the caller's own profile without its `defaultAgentProfile`, else the built-ins of the caller's harness |
| Harness | Any | Any but `codex` |
| Ticket | `--ticket`, inferred from the message, or a side ticket; an optional protocol and catch-up | `--ticket`, or the recorded one; no protocol, no catch-up |
| Prompt | The project context, then the message | A run context, then the message |
| Session file | `<stamp>.md` | `<stamp>.assistant.md` |

A resume restores the assistant ID and the dispatcher role from the latest record of the session, so the assistant keeps its role and the watches its ID owns.

A `codex` profile fails for an assistant: `codex exec` exits when its turn ends, which kills the background runs an assistant depends on. The other harnesses keep the session alive while its background work runs: see [Coding Agents](assistant-coding-sessions.md#coding-agents).

The run context tells a new assistant that it runs non-interactively, that its final message is its report to whoever started it, and to follow `alignfirst assistant guide`.

Each group reads the records of its own role, and a session of the other role fails with the name of the command that serves it. Older releases take the newest `<stamp>.md` as the latest agent run. The `.assistant` infix keeps an assistant run out of that lookup, also on another machine that shares the work files.

## The Role of a Session

The CLI knows the role of a non-interactive run from its environment. It keeps no record of the role of a caller, and `assistant guide` has no option for it.

| Caller | `assistant guide` (entry guide) | `assistant guide dispatcher` | `assistant new`, `assistant resume` | Held by |
| --- | --- | --- | --- | --- |
| Non-interactive assistant started with `--dispatcher` | Prints the dispatcher route only | Served | Accepted; `new --dispatcher` needs the `dispatcher` section | The CLI, from `ALIGNFIRST_DISPATCHER=1` |
| Non-interactive assistant started without it | Prints the working-session route only | Refused, as an unknown topic | Refused | The CLI, from `ALIGNFIRST_ASSISTANT_ID` set and `ALIGNFIRST_DISPATCHER` unset |
| Interactive coding-agent session | Prints both routes | Served | Accepted; `new --dispatcher` needs the `dispatcher` section | Its guides only |
| No assistant: a terminal, a cron, a CI job | Prints both routes | Served | Accepted; `--profile` is required without a recognized harness, and `new --dispatcher` needs the `dispatcher` section | Nothing to hold |
| Delegated coding agent | Refused | Refused | Refused | The CLI, from `ALIGNFIRST_DELEGATED_AGENT=1` |
| OpenClaw session | Prints the OpenClaw routes | Not served | Refused | The CLI, from the `openclaw` harness |

The CLI cannot tell an interactive dispatcher from another interactive session. For an interactive session, the role therefore rests on the guides: see ["Entry guide, playbook, entry topics"](assistant-templates.md#entry-guide-playbook-entry-topics).

`main` runs `assertNotDelegatedAgent`, then `assertMayStartAssistant` (`src/delegated-agent.ts`), before it parses the arguments. A help request passes the second guard only.

`new --dispatcher` fails when the configuration of the main worktree has no `dispatcher` section: the dispatcher guide reads its settings there, wherever the session starts.

## Dispatching Across Projects

A dispatcher starts every assistant from its start place, and names the project of the ticket in its message. `assistant new` adds the companion directory of the start place to the sandbox of the harness, and nothing for another project (`sandboxDirectories`, `src/code/code-cli.ts`). Under Pi or with `skipPermissions`, nothing is restricted. A harness in its normal permission mode may refuse a write in another project.

## Caller Identity

`resolveCallerIdentity` (`src/caller-identity.ts`) names the session that calls the CLI: `assistant:<id>` for a non-interactive assistant, else the session ID of the single detected harness. A plain terminal, OpenClaw, or several detected harnesses give no identity. Runs and watches record this key as their `owner`.

A delegated agent gets its own identity from its own harness session, since the session variables are stripped from its environment.

## Live Registry

`src/activity.ts` keeps one record per long command running on the machine, under `<home>/.alignfirst/activity/`: the runs of `code` and `assistant`, and `watch next`. The registry is best-effort, so it never blocks, fails or alters a run. A reader deletes a record whose process is conclusively gone, with the probe that seals stale session files.

`alignfirst assistant tree` (`src/assistant/tree.ts`) builds, from these records and the stored watches, the tree of the assistants that a caller started. Each assistant hangs under the owner that started it. The tree counts only what the CLI launched: a harness's native subagents and background commands are invisible to it.

## Live Evidence

`scripts/assistant-live-acceptance.mjs` runs real non-interactive assistants; [Live acceptance](pi-extensions.md#live-acceptance) gives its use and its scenarios. Its latest valid runs:

| Harness | Date | Scenario | Result |
| --- | --- | --- | --- |
| `agy` 1.5.29 | 2026-12-11 | `watch`, with `--dangerously-skip-permissions` | Done after 2h2m, woken three times, the second after a wait of 2 hours. The single `result` joins the messages of every turn without a separator. |
| `pi` 1.10.0 | 2026-12-13 | `watch` | The eight checks passed after 2h2m: three wake turns, four results in the record. |
| `claude` 2.1.341 | 2026-12-12 | `route` | The three checks passed. The scenario exercises no background work. |

The script runs left no watch and no activity record behind. A `question` run passed on 2026-12-12 on `pi` 1.10.0, before the scenario changed to questions left in the report: its current version has no live run.

Dispatcher runs across two disposable repositories, with a simulated board, passed without a real tracker. The rule that ties a requested merge to the commit the decider saw has no live run. A run on real platforms, GitLab and Linear on `pi` 1.10.0, passed on 2026-12-12, before the spec gate and the multi-project dispatcher.

No run proves:

- an assistant on Grok Build, an `agy` assistant in its sandboxed mode, or an `agy` resume;
- the interactive dispatcher beyond its route;
- the tracker scope, which stands until the user stops it, and the epic scope;
- a dispatcher started by a dispatcher;
- a dispatcher on `claude` or `agy`;
- a compaction of the dispatcher's session;
- an `Outcome: failed`, or a ticket left out;
- an approval or a review verdict.
