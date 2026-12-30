---
title: Coding Sessions
summary: How `alignfirst code` launches a coding agent, builds its environment, records its session file and stops it, and what each adapter relies on.
read_when:
  - changing how `alignfirst code` launches, tracks or stops a coding agent
  - adding a coding agent, or changing an adapter or the model resolution
---

# Coding Sessions

`alignfirst code` runs a coding agent for an assistant. `assistant new`, `resume` and `status` run the same engine with the role `assistant`: see [Assistant Runs](assistant-runs.md).

Two guides address its users. `alignfirst assistant guide code` (`templates/assistant/code.md`) tells an assistant how to launch and read a run on each harness. The setup topic `settings` gives the profiles, the models, the efforts, the quota, the agent environment and the resume rules.

## Source Map

Paths are relative to `packages/alignfirst/src`.

| Path | Responsibility |
| --- | --- |
| `code/code-cli.ts` | The entry: the dispatch of a command. |
| `code/code-context.ts` | The types and helpers that several modules share. |
| `code/code-args.ts` | The arguments. |
| `code/launch.ts` | The launch sequence. |
| `code/launch-guards.ts` | The launch guards. |
| `code/supervised-launch.ts` | What the dispatcher supervisor asks of the engine. |
| `code/code-status.ts` | `status`. |
| `code/code-help.ts` | The help. |
| `code/run-agent.ts` | The runner: the spawn, the child environment (`buildAgentEnv`), the streams and the termination. |
| `harness/harness.ts`, `harness/registry.ts` | The description port; the descriptions, by id. |
| `harness/adapter.ts`, `harness/adapters.ts` | The adapter port; the adapters, by id. |
| `harness/agent-adapter.ts`, `harness/model-catalog.ts`, `harness/quota-reader.ts` | The parts of the adapter port, with their shared helpers. |
| `harness/<id>/` | One harness: its description `<id>.ts`, then its adapter. |
| `code/code-settings.ts`, `code/code-config.ts` | The `code` section and its load-time checks; the selection of the profile and the layers of the child environment. |
| `code/session-file.ts` | The session file. |
| `code/models.ts`, `code/model-resolution.ts`, `code/model-lists.ts` | The model names of a profile, the resolution of a pattern, and the remembered lists. |
| `code/prompt.ts` | The prompts and their run contexts. |
| `code/login.ts` | The login instructions of an authentication failure. |
| `code/quota-cli.ts`, `code/quota.ts` | `alignfirst code quota`, with its remembered readings; the read of a source. |
| `code/one-shot.ts` | A run without a session file, for the judge of a watch and the probe of a usage limit. |

## Running the Agent

The CLI runs the agent as a direct foreground child until it exits, and never detaches itself. The assistant's harness backgrounds the CLI and wakes the assistant at its exit.

A launch runs every check that can refuse it before its first side effect:

```mermaid
flowchart LR
  A[Work-files gate] --> C[Profile selected]
  C --> D[Launch guards]
  D --> E[Ticket opened or reserved]
  E --> F[Session file written]
  F --> G[Model resolved]
  G --> H[Companion created, agent spawned]
```

The work-files gate is the check of `alignfirst plans check`. The guards check the session records. A resume reads them before the profile selection, since it keeps the recorded profile. The guards refuse a resume of a running session or on another agent. They also refuse a protocol run beside another one in the same worktree or on the same ticket. The model resolution comes after the session file, so a catalog failure is recorded in it.

The CLI creates a missing companion before the spawn ([Companion Directories](companion-directories.md)). In normal permission mode, `sandboxDirectories` adds it to the agent's sandbox as an extra folder, under the `launch.sandbox` rules of the harness. Pi and a `skipPermissions` launch get no extra folder. The setup topic `coding-agent-assistant` gives the limits of each sandbox.

## The Child Environment

`buildAgentEnv` (`code/run-agent.ts`) builds the agent's environment in the layers of the setup topic `settings` ("Agent environment"). After the profile, it strips the markers and session variables of every coding agent, the harness and role variables of AlignFirst, and `ALIGNFIRST_HOME`. The required layer comes last: the `launch.env` of the harness description, the role variables of the run and the [AlignFirst home of the launcher](alignfirst-home.md#propagation). Only this layer therefore sets a role variable or `ALIGNFIRST_HOME`.

Some variables of the caller pass through on purpose:

- `TRACEPARENT` and `TRACESTATE` nest the child's trace under the assistant's tool call that launched it.
- Host-app identity variables, such as `PASEO_AGENT_ID`, stay because the child acts in the host app as the assistant's hands. Its `paseo run` runs in the assistant's workspace, and its `paseo send` is signed as the assistant. Its `schedule --target self` reaches the assistant, which outlives it.
- `OPENCLAW_SHELL` stays, because OpenClaw's own CLI relies on it. An agent launched from OpenClaw inherits it, so the resolution of the assistant's harness detects a coding agent first.

## The Session File

The session file is the durable handoff of a run: its frontmatter, its transcript, then a `---- Result ----` block that `code status --result` reads. It lives under the project's `_sessions` location, below the ticket directory when the run has a ticket.

```mermaid
stateDiagram-v2
  [*] --> Running: launch writes <stamp>.running.md
  Running --> Ended: the agent exits
  Running --> Ended: the termination handler seals it
  Running --> Ended: a status query or a launch finds its process gone
  Running --> Running: foreign, legacy or uncertain record
  Ended --> [*]: renamed <stamp>.md
```

An ended record has the status `succeeded` or `failed`, and an exit reason that `CompletionUpdate` (`code/session-file.ts`) lists. A status query or a launch seals a stale record as `terminated`. It requires the machine ID of this AlignFirst home and a process conclusively gone (`process-probe.ts`). A record of another machine, a legacy record or an uncertain probe stays `running`, and keeps blocking the launches it collides with.

`alignfirst sync` leaves `*.running.md` out of its snapshots, so a log reaches the work-files repository only once its run has ended.

The Result block lists every completed response of the run, oldest first. [Coding Agents](#coding-agents) gives what counts as a response.

The error of a failed run goes to this block alone, since raw provider output may hold a credential. The diagnostic of the command points to the file. A reader of the block, such as `assistant status --result`, gets the raw error.

## Termination

On POSIX, the agent runs in its own process group, so the terminal's signals reach only the CLI. The CLI forwards one `SIGTERM`, waits for the agent's shutdown within a grace, then kills the group and seals the session as `terminated`. `run-agent.ts` comments each rule. Three native behaviors shape them:

- Pi's headless mode handles `SIGTERM` but not `SIGINT`: a Ctrl+C delivered to Pi would kill it before its extensions stop their background jobs. Pi also exits at once on a second `SIGTERM`.
- Claude Code shuts down on `SIGTERM`.
- `codex exec` handles `SIGTERM` as Ctrl+C, and on Linux its commands receive a parent-death signal.

The separate process group has three consequences:

- Ctrl+Z suspends only the CLI. The agent keeps working until its output pipe fills.
- A `SIGKILL` of the CLI leaves the agent running until a write to its closed output pipe fails. The assistant's harness owns the supervision of the process tree, and nothing promises crash-proof cleanup of the descendants.
- A process that the agent left in its group survives a Ctrl+C that arrives after the agent's exit.

## Authentication

When the agent's login is missing or expired, the run seals with `exitReason: auth_required` and exits with code `2`. One text, from `renderAuthenticationFailure` (`code/login.ts`), serves as the Result block and as the stderr diagnostic: an OpenClaw assistant reads the Result block only. The provider's own error follows it in the Result block alone.

The text gives the login command of the profile, which reproduces what selects the account. It targets bash or zsh. It may print the run's directory, the native directory and `HOME`, never a profile `env` value. These paths reach the work-files repository with the session file.

## Usage Limit

A failed run that a usage limit of the account refused seals with `exitReason: usage_limit`, and exits with code `1` like any other failure. The dispatcher supervisor [waits it out](dispatcher-waits.md#usage-limit). `findUsageLimit` (`code/run-agent.ts`) reads the evidence:

| Evidence | Harness | Verified by |
| --- | --- | --- |
| A `rate_limit_event` with the status `rejected` | Claude Code | One run refused at the 5-hour limit of Claude Code 2.1.358. |
| The error of a ChatGPT limit, with either login (`harness/pi/pi-agent.ts`) | Pi | The source of Pi 1.11.0, and a run of it against a local stub. No real refusal was observed. |
| The wording "You've hit your … limit" (`code/usage-limit.ts`) | Any | Refused runs of Claude Code. The binaries alone for Codex 0.180.0, Grok Build 2.0.25 and Antigravity 1.6.4. The source alone for Pi. |

Any other limit ends as a plain `error`. The wording also matches a spend cap and, under Pi, the limit that the admin of a ChatGPT workspace sets. Neither resets: the supervisor then waits until someone raises it.

The event gives the reset time. Pi gives it only for its Codex login over the `sse` transport, which is not the default.

Pi keeps the text of a refusal, without its code. The adapter leaves out the ambiguous ones, such as the `rate_limit_error` of Anthropic.

Two cases of Claude Code remain open:

- **Extra usage.** The adapter ignores the field `isUsingOverage` of the event. If the status stays `rejected` while requests pass on that usage, any failure seals as `usage_limit`. The supervisor then waits it out as a [false limit](dispatcher-waits.md#false-limit).
- **Two wordings.** "You're out of extra usage" and "Usage limit reached" escape the pattern. The Anthropic API sends the first (Pi issues [#2943](https://github.com/earendil-works/pi/issues/2943) and [#6888](https://github.com/earendil-works/pi/issues/6888)). The second was read in the binary.

## Coding Agents

Each coding agent has two parts under `harness/<id>/`:

- **Its description** holds its facts, rules and texts. It spawns no process and reads no file, so any module reads it, through `registry.ts`.
- **Its adapter** runs the native commands and reads their output. Only the modules that drive a coding agent load it, through `adapters.ts`.

A harness imports the ports, and the leaf utilities that the root `biome.json` lists, which load nothing of `harness/`. The lint fails on any other import, on an import cycle, and on a branch on a harness id. OpenClaw runs assistants only: `harness/openclaw/` has no adapter, and any module may import it.

The native CLIs differ where a run depends on them:

| Harness | Background work after the turn | Responses in the Result block | Resume |
| --- | --- | --- | --- |
| `claude` | `claude -p` waits for its background subagents and commands, then wakes the agent. | One per turn | — |
| `codex` | `codex exec` exits when its turn ends, which stops its subagents and background commands. The prompt of a new session tells the agent to wait for them first. | One | — |
| `pi` | The harness loop keeps Pi running while its jobs run: see [Pi Extensions](pi-extensions.md#harness-protocol). | One per assistant message that ends with `stop` | From the recorded directory only |
| `agy` | Antigravity waits for a non-daemon background command or a subagent, and wakes the agent. | One for the run | From any directory |
| `grok` | Grok Build waits for its background commands and subagents, and wakes the agent. | One that joins every turn, from the final `result`: the message events may repeat a text | — |

Grok Build and Antigravity take the prompt as text, even when it starts with a slash command. Pi fails a run whose prompt it handled as a command.

A resume checks the native session ID that the agent reports. The runner stops a child whose ID is missing or differs as soon as it reads it. Most adapters receive the prompt at spawn, so the prompt may have started by then. Pi reports its ID in answer to `get_state`, and the runner sends the prompt only after that check.

On an unknown `--conversation`, Antigravity starts a new conversation instead of failing. Its different ID arrives at `init`, before the model is called, so the same guard stops it early. An unknown Grok Build ID fails without starting a new conversation.

Grok Build 2.0.21 was checked live through `alignfirst code` on 2026-12-15: a new run, a resume, an authentication failure and a background wake. Pi's support is in [Pi Extensions](pi-extensions.md#supported-and-tested-baseline).

## Adding a Harness

Paths are relative to `packages/alignfirst`, except `scripts/`.

1. In `src/harness/<id>/`, write the description, then the adapter.
2. Add the description to `CODING_AGENTS` (`src/harness/registry.ts`), and the adapter to `HARNESS_ADAPTERS` (`src/harness/adapters.ts`).
3. In `templates/harness/<id>/`, write a partial for each required [slot](assistant-templates.md#blocks). Add the harness to the variants of `test/assistant/guide-renders-suite.ts`.
4. Complete the lists written by hand: the setup topics (`templates/setup/topics/`, `src/setup/topics.ts`), the READMEs, these documents, the variables of `scripts/*-live-acceptance.mjs`, and `deployment-profiles.mjs` of the `alignfirst-openclaw-setup` skill.

TypeScript refuses an incomplete description, or one without its adapter. It also refuses an adapter without the model catalog or the quota reader that its description announces. Only the render fails on a missing partial.

## Models

A pattern resolves against the remembered model list of its harness and profile, else against the native catalog. The setup topic `settings` gives the rules ("Model patterns", "The model memory"). The lists live in [the assistant store](assistant-architecture.md#the-assistant-store).

A launch, `code models` and the judge of a watch build the same discovery context (`modelDiscoveryContext`), so they address the same remembered list.
