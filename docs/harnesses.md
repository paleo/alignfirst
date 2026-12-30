---
title: Harnesses
summary: How the code of each harness is grouped, the rules that keep it there, and what the native CLIs do differently.
read_when:
  - adding a harness
  - changing the description, the adapter or the guide partials of a harness
---

# Harnesses

What depends on a harness lives in its own directories. The rest of the CLI reads it through the registries: `alignfirst code`, the guides, the skills, `doctor`, the judge of a watch and the message addresses. Paths are relative to `packages/alignfirst`, except `scripts/`.

## Source Map

| Path | Responsibility |
| --- | --- |
| `src/harness/harness.ts`, `src/harness/registry.ts` | The description port; the descriptions, by id. |
| `src/harness/adapter.ts`, `src/harness/adapters.ts` | The adapter port; the adapters, by id. |
| `src/harness/agent-adapter.ts`, `src/harness/model-catalog.ts`, `src/harness/quota-reader.ts` | The parts of the adapter port, with their shared helpers. |
| `src/harness/<id>/` | One harness: its description `<id>.ts`, then its adapter. |
| `templates/harness/<id>/` | Its [partials](assistant-templates.md#blocks) for the guides. |

A coding agent has two parts:

- **Its description** holds its facts, rules and texts. It spawns no process and reads no file, so any module reads it, through `registry.ts`.
- **Its adapter** runs the native commands and reads their output. Only the modules that drive a coding agent load it, through `adapters.ts`.

OpenClaw runs assistants only: `src/harness/openclaw/` has no adapter, and any module may import it.

## Rules

The lint enforces the boundary, through the root `biome.json`:

- A harness directory imports its own files, the modules at the root of `src/harness/` except the two registries, and the leaf utilities that `biome.json` lists.
- The rest of `src/` imports no harness directory except `src/harness/openclaw/`.
- The rest of `src/` branches on no harness id. The rule matches an expression named `harness` or `agent`, in a `switch`, or compared with a quoted string through `===` or `!==`, in either order. Another form, such as `==` or `includes()`, escapes it.
- No import cycle exists in the repository.

Two rules rest on the review:

- A member of the description exists because a module outside the harness directories reads it. A fact that one harness alone uses stays in its directory.
- In `src/`, a help text or an error that lists the harnesses builds its list from the registry. A message about one harness takes its `name` or `id` from the description. Reference prose that prints for every profile may name a harness.

## Coding Agents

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

1. In `src/harness/<id>/`, write the description, then the adapter.
2. Add the description to `CODING_AGENTS` (`src/harness/registry.ts`), and the adapter to `HARNESS_ADAPTERS` (`src/harness/adapters.ts`).
3. In `templates/harness/<id>/`, write a partial for each required [slot](assistant-templates.md#blocks). Add the harness to the variants of `test/assistant/guide-renders-suite.ts`.
4. Complete the lists written by hand: the setup topics (`templates/setup/topics/`, `src/setup/topics.ts`), the opening of `templates/assistant/playbook/playbook.md`, the READMEs, these documents, the variables of `scripts/*-live-acceptance.mjs`, and `deployment-profiles.mjs` of the `alignfirst-openclaw-setup` skill.
5. In `test/harness/`, write the tests of the adapter under `<id>/`, and complete `harness-environment.test.ts`.

TypeScript refuses an incomplete description, or one without its adapter. It also refuses an adapter without the model catalog or the quota reader that its description announces. Only the render fails on a missing partial.
