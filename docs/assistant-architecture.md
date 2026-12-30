---
title: AlignFirst Assistant Architecture
summary: The map and the vocabulary of the assistant commands, and how the assistant guide renders for each session.
read_when:
  - onboarding to the AlignFirst Assistant code
  - changing the assistant guide, its render facts or `assistant context`
---

# AlignFirst Assistant Architecture

The AlignFirst Assistant is the part of the `alignfirst` CLI that an assistant uses. `assistant guide` prints the playbook, and `assistant context` the project's assistant instructions. `code` delegates work to a coding agent. `assistant new|resume|status|tree` start and follow non-interactive assistants, and `dispatcher` supervises a dispatcher. `message` carries messages between sessions, `feedback` records what surprised the assistants, and `project` inventories the host's projects.

Its users are agents, so `--help` and the guides are the user reference: the playbook under `packages/alignfirst/templates/assistant/`, and the setup topics `settings`, `coding-agent-assistant` and `assistant-project`. The [README](../packages/alignfirst/README.md#alignfirst-assistant) covers installation. This document and the following ones hold what they leave out:

- [Coding Sessions](assistant-coding-sessions.md) — the engine of `alignfirst code`: the launch, the child environment, the session file, the models.
- [Harnesses](harnesses.md) — the code of each harness.
- [Assistant Runs](assistant-runs.md) — non-interactive assistants on that engine, the role of a session, the caller identity and the live registry.
- [Dispatcher Supervisor](dispatcher-supervisor.md) — `alignfirst dispatcher run`: the turns, the events, the sessions and the log.
- [Dispatcher Waits](dispatcher-waits.md) — the retries of a failed turn, and the wait for a usage limit.
- [Messages Between Sessions](assistant-messages.md) — `alignfirst message`: the addresses, the inbox, the discussions and the awareness check.
- [AlignFirst Home](alignfirst-home.md) — the directory of the settings and the state, and `ALIGNFIRST_HOME`.

## Vocabulary

The code, the help, the guides and the docs give each notion one name.

| Term | Meaning |
| --- | --- |
| assistant | The session that talks with the user and delegates the coding to agents. An assistant that works on a request carries its ticket. |
| agent | A coding agent that `alignfirst code` runs for an assistant. |
| harness | The program that runs an assistant or an agent: Claude Code, Codex, Pi, Antigravity, Grok Build or OpenClaw. |
| headless | Said of a harness that runs without its user interface, such as `codex exec`. A fact about the harness, never about the assistant. |
| dispatcher | A kind of non-interactive assistant. It hands the tickets of one or several projects to assistants, each on a ticket of its own, and tracks them. It carries no ticket and holds no authority on the work. |
| supervisor | The process of `alignfirst dispatcher run`. It has no model: it waits for the dispatcher, runs its assistants and polls its watches. |
| turn | One run of a dispatcher on the events that are pending. |
| start place | The project where `alignfirst dispatcher run` starts. Its main worktree identifies the dispatcher and gives every dispatcher setting. The guides name the path of that worktree START_PATH. |
| user | The person or the team that decides on the work of an assistant. |
| interactive | Said of an assistant the user talks to in its conversation. |
| non-interactive | Said of an assistant started by `alignfirst assistant new` or by the supervisor: nobody answers during its run. |
| handover | An interactive session hands a ticket over to an assistant that it starts for the ticket. |
| question channel | How a dispatcher asks the user. A non-interactive assistant has none: it leaves its questions in its report. |
| owner | The caller of the CLI that a run or a watch belongs to. |
| address | The caller identity of a session, as the target of a message. |
| source | What the CLI records about the sender of a message: a clue to who speaks, never a proof. |
| discussion | A record that links two addresses, open or closed. Its messages wake each side. |
| awareness | The regular check of an assistant: the quota warnings, then its messages. Also the setting that enables it. A non-interactive assistant other than a dispatcher has it whatever the setting. |
| entry guide | The page `alignfirst assistant guide` prints without a topic. |

The relation to a dispatcher or an interactive session takes a verb or a possessive, as in "the assistant it started for the ticket". Only a guide that addresses the interactive session says "the ticket's assistant". Elsewhere the term is ambiguous: during the spec, the interactive session is the assistant on the ticket.

## Source Structure

Paths are relative to `packages/alignfirst`.

| Path | Responsibility |
| --- | --- |
| `src/assistant/assistant-cli.ts` | The `assistant` group: `guide`, `context`, and the routing of `new`, `resume` and `status` to the `code` engine. |
| `src/assistant/guide/` | `alignfirst assistant guide`: the topics of each context (`topics.ts`), the renderer (`render-template.ts`) and the global section of the entry guide. |
| `src/harness/` | What depends on a harness: the registries and one directory per harness. See [Harnesses](harnesses.md). |
| `src/assistant/harness.ts` | The assistant's harness, resolved at each invocation from the registry, and the guide platform of its description. |
| `src/assistant/harness-variables.ts` | The names of the harness and role variables. |
| `src/commands/assistant-context.ts` | `alignfirst assistant context`, with its sections rendered from `alignfirst.json`. |
| `src/assistant/assistant-settings.ts`, `src/assistant/dispatcher-settings.ts` | The `assistant` and `dispatcher` sections of `alignfirst.json`. |
| `src/assistant/tree.ts` | `alignfirst assistant tree`. |
| `src/assistant/awareness.ts`, `src/assistant/caller-awareness.ts` | `alignfirst assistant awareness`, and which caller has awareness. |
| `src/code/` | `alignfirst code`, and the engine of `assistant new`, `resume` and `status`. See [Coding Sessions](assistant-coding-sessions.md). |
| `src/dispatcher/` | `alignfirst dispatcher`: the supervisor, the queue of a dispatcher session and the read commands. See [Dispatcher Supervisor](dispatcher-supervisor.md). |
| `src/message/` | `alignfirst message`: the inbox, the addresses and the render of a message. See [Messages Between Sessions](assistant-messages.md). |
| `src/delegated-agent.ts` | The guards that refuse a command to a session by its role. |
| `src/caller-identity.ts`, `src/activity.ts` | The caller identity and the live registry. See [Assistant Runs](assistant-runs.md). |
| `src/settings.ts` | The `settings.json` of the AlignFirst home. |
| `src/store/` | The SQLite store of the AlignFirst home. See [The Assistant Store](#the-assistant-store). |
| `src/feedback/` | `alignfirst feedback`. |
| `src/project/` | `alignfirst project`. |
| `src/legacy-names.ts` | The detector of the former names. |
| `templates/assistant/` | The entry guide, the playbook and its topics (`playbook/`), and the guides `code.md` and `project.md`. |
| `templates/harness/` | The partials of each harness. |

The assistant commands call the rest of the package in-process: the configuration report, the work-files gate, the tickets and the companion context. The entry of each group converts their errors with `toCliError` (`src/cli-error.ts`), and `main` reports a `CliError` with exit code 1.

## The Guide Render

[Assistant Templates](assistant-templates.md) gives the rules of the templates: the contexts, the entry topics, the blocks and the placeholders. A render takes its facts from the invocation:

| Fact | Source |
| --- | --- |
| Platform, `openclaw` or `codingAgent` | The description of the assistant's harness. `codingAgent` when the harness is unrecognized. |
| Surface, `slack`, `discord` or `app` | `--channel`, under `openclaw`. |
| Harness | The assistant's harness, under `codingAgent`. Absent when unrecognized: a slot then takes the partial of every coding agent. |
| `interactive` or `nonInteractive` | `ALIGNFIRST_ASSISTANT_ID`, under `codingAgent`. Always `interactive` under `openclaw`. |
| Dispatcher role | `ALIGNFIRST_DISPATCHER=1` on a non-interactive run. It has no block: it serves the `playbook` and `dispatcher` topics, its entry topics. |
| `dispatched` or `undispatched` | `ALIGNFIRST_DISPATCHED=1`, on a non-interactive run without the dispatcher role. |
| Caller outside any harness | No harness requested or detected, and no `ALIGNFIRST_ASSISTANT_ID`. It has no block: it serves the `playbook` and `dispatcher` topics. |
| `awareness` | The setting `awareness` of the machine settings, or a non-interactive assistant other than a dispatcher. |
| `handover` | An interactive session under `codingAgent`, whose harness is unrecognized or wakes it at the end of a background command (`session.backgroundWake`). It also serves the `ticket-handover` topic. |
| `autoHandover` | The value `"auto"` of the setting `ticketHandover`. |

`resolveAssistantHarness` reads the caller environment at each invocation; the setup topic `settings` gives its order ("The assistant's harness"). [The Role of a Session](assistant-runs.md#the-role-of-a-session) gives what each caller gets.

The entry guide and `assistant guide project` are the only `openclaw` renders without a surface. The `watch --guide` render shares the renderer without the session facts. `test/assistant/guide-renders-suite.ts` renders the guides of each kind of assistant.

## Project Context

["Project assistant instructions"](assistant-templates.md#project-assistant-instructions) says what `alignfirst assistant context` prints and when the guides call it.

The assistant settings section prints one line, `Work without a ticket: <instruction>`, whose instruction follows the mode of `assistant.newTicket` (`resolveAssistantSettings`). Step 1 of the `change` guide cites the line by its label, so the label is fixed. `alignfirst context` and `alignfirst conventions` leave the section out. The setup topic `assistant-project` gives the modes.

Only a dispatcher acts on the dispatcher settings, so only its session gets their section, from its start place. A caller outside any harness, such as a terminal, gets it too (`readsDispatcherSettings`). Without a `dispatcher` section in the configuration, both get one line that says so, and `dispatcher run` refuses to start.

## Delegated Agents

`code new` and `code resume` set `ALIGNFIRST_DELEGATED_AGENT=1` in the required layer of the agent's environment, which a profile cannot change. Under it, the CLI refuses the commands reserved for the assistant (`assertNotDelegatedAgent`). `ALIGNFIRST_AGENT_ID` sits beside it, and gives the agent its [caller identity](assistant-runs.md#caller-identity).

Delegated agents run the test suites. Every test helper and script that spawns the built CLI therefore removes the variable from the child environment, or starts from a clean one. `scripts/test/isolate-alignfirst-home.mjs` likewise drops `ALIGNFIRST_HOME` for the suites.

## Settings

`src/settings.ts` loads the `settings.json` of the [AlignFirst home](alignfirst-home.md) for the whole CLI. The setup topic `settings` (`templates/setup/topics/settings.md`) is the reference of its keys and its validation.

The checks of the `code` section sit at two levels. A load checks each property and each profile alone, and ignores an invalid one with a warning (`codingProfileProblem`, `src/code/code-settings.ts`). A selection checks what needs every profile or the resolved harness (`resolveCodeConfig`, `src/code/code-config.ts`). A command that needs an ignored value fails.

## The Assistant Store

`assistant.store.sqlite` is one SQLite file for the invocations that share an [AlignFirst home](alignfirst-home.md). `store/sqlite.ts` is the only module that knows the two runtimes: `node:sqlite` under Node.js, `bun:sqlite` under Bun. Node.js has `node:sqlite` without a flag from 22.13, while the package's `engines` is `>=22.11.0`: a command that needs the store fails below that version.

`store/database.ts` opens the file and brings it to the current schema. A schema change is a new step at the end of `MIGRATIONS`. An older CLI refuses a file of a later schema and leaves it untouched.

A command reaches the store in one of two ways:

| Access | Used by | When the store cannot be used |
| --- | --- | --- |
| Lenient, `Memory` (`store/memory.ts`) | The model lists, the quota readings | It stays unavailable for the invocation: reads find nothing, writes do nothing. Only `alignfirst code models` reports it. |
| Required, `openStoreDatabase` | The feedback, the dispatcher commands, the messages | The command fails with the reason. |

`Memory` keeps rebuildable values in the table `store`, keyed by `realm` and `entry`, with a JSON `payload`. These conventions bind a new attribute:

- `realm` is `global` for a row that belongs to no project. A project row would take `project:{project-path}`.
- `entry` is written as a Redis key: `type:id` pairs, then the attribute, such as `harness:{harness}:profile:{profile}:models`.
- The payload's shape belongs to the attribute.
- A migration may delete the rows of a rebuildable attribute, such as the model lists, instead of converting them.

The feedback, the dispatchers and the messages have tables of their own.

## Workspaces

The assistant has no lifecycle engine of its own: it runs the `alignfirst workspace` commands, in the foreground, and keeps the coding delegation apart. See [Workspace Package Architecture](workspace-architecture.md) and the playbook topics `project-workspace-setup` and `workspace-cleanup`.

## Project Inventory

`alignfirst project` (`src/project/`) scans a root for projects, their workspaces and their port ranges, with one configuration report per project. `templates/assistant/project.md` is its reference. The inventory reports the registry's `assistant` selection of each project without resolving a launch profile, so it needs no available coding agent.

## Former Names

The assistant was the `aligndev` CLI. Until version 1, a compatibility layer reads its names: the settings file, the session directories, the registry keys, the harness variable and two command aliases. Each piece carries the comment `// compat(aligndev): remove in v1`. `detectLegacyNames` reports the leftovers to `doctor` and to the `setup status` report.

The final `aligndev` release on npm names bare `alignfirst setup`, which prints the entry guide of the setup guide.
