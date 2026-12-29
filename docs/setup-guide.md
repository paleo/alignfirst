---
title: Setup Guide
summary: How the setup guide and its report are stored and rendered, and the rules for writing a setup topic.
read_when:
  - writing or adding a setup topic
  - changing the setup status report or the bootstrap section
---

# Setup Guide

`alignfirst setup` tells an agent how to install, configure or upgrade AlignFirst tooling. It offers a guide of topics (`setup guide`), an inspection (`setup status`), and two commands that perform steps (`setup init`, `setup instructions`). The `# Setup` section of `alignfirst context` points agents to it.

| Path | Holds |
| --- | --- |
| `packages/alignfirst/templates/setup/entry.md` | The entry guide: routes by intent, the topic list, the cross-cutting rules |
| `packages/alignfirst/templates/setup/topics/` | One template per topic |
| `packages/alignfirst/templates/setup/snippets/` | The canonical bootstrap sections |
| `packages/alignfirst/src/setup/topics.ts` | The topic registry and the renderer, with its placeholders |
| `packages/alignfirst/src/setup/report.ts` | The `setup status` report |
| `packages/alignfirst/src/setup/instructions.ts` | The diagnosis of the bootstrap section |

## The Report and the Entry Guide

The `setup status` report and `doctor` share one split, the machine then the project, and their inspections (`src/inspection.ts`). Outside a repository, a single `Git` line stands for the whole project scope.

The entry guide reads the report. It quotes the item names, the `error:` and `repair:` markers, and the `Git` texts `not a repository` and `project items skipped`. A change to one of these strings changes `entry.md`.

## Adding a Topic

1. Create `templates/setup/topics/<name>.md`, starting with its `#` heading.
2. Add its entry to `SETUP_TOPICS`.
3. Add a route line to `entry.md` when users reach the topic by intent.
4. Run `test/setup.test.ts`. It renders every topic, and fails on a surviving placeholder, a pointer to an unregistered topic, a stray launcher or a README pointer.

A renamed topic keeps its former name in `TOPIC_ALIASES`.

## Writing Rules

- **One home per concept.** A fact lives in one topic. Other topics point to it. The `install` topic, for example, is the home of the installed CLI.
- **Pointers are commands.** Write `` `{{CMD}} setup guide <topic>` ``, and quote a section title when the pointer targets a section. Error messages in the packages cite topics the same way, such as "Convert the Companion Registry" in `alignfirst setup guide upgrade`. Keep those titles stable.
- **Launchers are placeholders.** `{{CMD}}` is the caller's form, for a command the agent runs, the managed `{{CMD}} skills` commands included. `{{RUNNER_CMD}}` is the runner form, for a command that lands in a committed project file or installs the CLI. It works for a teammate without the installed CLI. `{{SKILLS}}` is the `skills` CLI, for the skills that AlignFirst does not manage. A literal launcher states a fixed fact, such as the explicit Bun form; `FIXED_LAUNCHERS` in `test/setup.test.ts` lists them.
- **The AlignFirst home is a placeholder.** `{{ALIGNFIRST_HOME}}` renders the [AlignFirst home](alignfirst-home.md) of the caller. The literal `~/.alignfirst` serves only for the install store, as in `~/.alignfirst/install/`. `test/alignfirst-home.test.ts` checks it.
- **Mechanical steps are commands.** When a command performs a step, such as `setup init` or `companion register --item`, the topic gives the command instead of the manual procedure.
- **Never restate another guide.** Point to a fact that `workspace --guide`, `docmap --guide` or `assistant guide` already states.
- **No pointer to a README.** A README addresses human readers. A guide states what its reader needs, or points to a command.

## The Bootstrap Section

`snippets/bootstrap.md` is the canonical section that tells an agent to run `alignfirst context`. `setup instructions`, the `setup status` report, `setup init` and `doctor` all diagnose the project's `AGENTS.md` and `CLAUDE.md` against it. The comparison ignores the launcher, so a team may write the bare `alignfirst context`.

Changing the snippet's wording turns the section of every existing project into `differs`. This repository's `AGENTS.md` carries the canonical section: `ALIGNFIRST_HOME="$(mktemp -d)" node packages/alignfirst/bin/alignfirst.mjs setup instructions` must report it as current.

## Other Guide Templates

`alignfirst assistant guide` and `alignfirst watch --guide` render their own templates, with blocks: see [AlignFirst Assistant Architecture](assistant-architecture.md#the-guide-render) and [Watch Architecture](watch-architecture.md#the-guide).

## The OpenClaw Skill

The OpenClaw setup lives in a separate skill, `skills/alignfirst-openclaw-setup/`, installed through `npx skills add`. [Agent Skills](agent-skills.md) explains why it stays outside the package. The skill holds the admin-repository template under `assets/openclaw-assistant-template/`.

Its pointers to the setup guide are literal `npx -y alignfirst setup guide <topic>` commands, and it points to no README either. Bump its `metadata.version` whenever the skill or its assets change: its freshness gate compares that version with the one on `main`. `scripts/test/openclaw-setup-skill-links.test.mjs` checks its links.
