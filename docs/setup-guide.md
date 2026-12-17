---
title: Setup Guide
summary: How `alignfirst setup guide` is stored, rendered and maintained — templates, topic registry, placeholders, the bootstrap section, the assistant guide templates and the OpenClaw skill.
read_when:
  - changing a setup topic or the setup entry guide
  - adding a setup topic
  - changing the canonical bootstrap section or its diagnosis
  - changing a template of `alignfirst assistant guide`
  - changing the skill `alignfirst-openclaw-setup`
  - changing the template of `alignfirst watch --guide`
---

# Setup Guide

`alignfirst setup guide` tells an agent how to install, configure or upgrade AlignFirst tooling in a project. It ships inside the `alignfirst` package and is read through the CLI:

| Command | Prints |
| --- | --- |
| `alignfirst setup guide [<topic>]` | The entry guide, or one topic. Bare `alignfirst setup` also prints the entry guide. |
| `alignfirst setup status` | The inspection report: `# Machine state`, then `# Project state` |
| `alignfirst setup init` | Performs the protocol adoption steps |
| `alignfirst setup instructions` | The bootstrap section's status and canonical text |

`alignfirst context` ends with a `# Setup` section (`templates/context/setup.md`) that points agents at `alignfirst setup guide`.

## Machine and Project Scopes

The status report, `doctor` and the entry guide's answer to an open request share one split: the machine, then the project. The machine scope covers the CLI and its pins, the settings, the companion registry, the global skills and the legacy signals. The project scope covers the current repository.

`inspectMissingRepository` in `src/inspection.ts` detects the repository for both commands. Outside one, the project scope is a single `Git` line, `not a repository; project items skipped` in the report and `[info] Git: not a repository; project checks skipped` in `doctor`. When the detection fails, such as without Git, that line carries the error, its cause and the same skip. The entry guide presents the machine part only in both cases, and reports the error. The `Legacy` item keeps its machine signals without a project root.

The report has no levels: each failed check reads `error: <message>`, whether it throws or `doctor` reports it at `error` level. The entry guide calls a part ready only when no item reads `error:` or names a `repair:`. Under the label `Companion registry`, the report validates the registry file alone, without Git; `doctor` also audits its keys and directories.

## Templates

Everything lives under `packages/alignfirst/templates/setup/`:

- `entry.md` — routes by intent, the topic list and the cross-cutting rules;
- `topics/<name>.md` — one file per topic;
- `snippets/bootstrap.md` and `snippets/global-bootstrap.md` — the canonical instruction sections;
- `examples/alignfirst.json` — the sample workspace manifest.

The source is in `packages/alignfirst/src/setup/`: `topics.ts` (registry and renderer), `report.ts` (state report), `init.ts`, `instructions.ts` (pure diagnosis and insertion) and `instruction-status.ts` (file access, shared with `doctor`). `src/commands/setup.ts` routes the sub-commands.

## Topic Registry

`SETUP_TOPICS` in `src/setup/topics.ts` declares each topic's `name`, `title` (the template's `#` heading) and one-line `description`. The entry guide's topic list and the unknown-topic error render from it. `TOPIC_ALIASES` keeps a renamed topic reachable under its former name, such as `aligndev-settings` for `settings`, until version 1; the lists show only the new name.

To add a topic:

1. Create `templates/setup/topics/<name>.md`, starting with its `#` heading.
2. Add its entry to `SETUP_TOPICS`.
3. Add a route line to `entry.md` when users reach it by intent.

`test/setup.test.ts` renders every registered topic and fails when a placeholder survives, or when a template names `setup guide <name>` for an unregistered topic.

## Placeholders

`renderSetupTemplate` renders them in this order:

| Placeholder | Rendered as |
| --- | --- |
| `{{CMD}}` | The caller's invocation form, for a command the agent runs: `alignfirst` from a direct launch, or the runner it was launched with, such as `npx -y alignfirst` |
| `{{RUNNER_CMD}}` | The caller's runner form (`ctx.runnerForm`), for a command written into a file committed in the project: `npx -y alignfirst` from a direct launch under Node.js, `bunx --bun alignfirst` under Bun, otherwise the caller's runner |
| `{{TOPICS}}` | The topic list from the registry |
| `{{SKILLS}}` | The `skills` CLI through the caller's package runner, such as `npx -y skills` or `pnpm dlx skills`, for the `npx` variant and `alignfirst-openclaw-setup` |
| `{{NPX_SKILLS_INSTALL}}` | The `skills add` command of the default skills, from the source of the `npx` variant (see [agent-skills.md](agent-skills.md)); templates add the code fence |
| `{{SAMPLE_MANIFEST}}` | The content of `examples/alignfirst.json` |
| `{{PROJECT_PATH}}` | The main-worktree path, in `snippets/global-bootstrap.md` only |

## Writing Rules

- **One home per concept.** A fact lives in one topic. Other topics point to it. The `install` topic, for example, is the home of the installed CLI: its commands, store, `PATH` entry, runtime and settings.
- **Pointers are commands.** Write `` `{{CMD}} setup guide <topic>` ``, and quote a section title when the pointer targets a section. Error messages in the packages cite topics the same way, such as "Convert the Companion Registry" in `alignfirst setup guide upgrade`. A message renders the caller's form when it knows it; otherwise it writes `alignfirst`. Keep those titles stable.
- **Launchers are placeholders.** Write `{{CMD}}` for `alignfirst`, including the `{{CMD}} skills` commands of the managed skills, `{{RUNNER_CMD}}` for an `alignfirst` command that lands in a committed project file or installs the CLI, and `{{SKILLS}}` for the `skills` CLI, which serves only the skills that AlignFirst does not manage. The runner form works for a teammate without the installed CLI. A literal launcher states a fixed fact, such as the explicit Bun form `bunx --bun alignfirst` or the launcher of the `npx` skill variant; `FIXED_LAUNCHERS` in `test/setup.test.ts` lists them.
- **Mechanical steps are commands.** When a command performs a step (`setup init`, `setup instructions --write`, `companion register --item`), the topic gives the command instead of the manual procedure.
- **Never restate another guide.** A fact already stated by `workspace --guide`, `docmap --guide` or `assistant guide` is pointed to.
- **No pointer to a README.** A README addresses human readers. A guide states what its reader needs, or points to a command. `test/setup.test.ts` fails on a link to a README and on the words "package README".

## The Bootstrap Section

`snippets/bootstrap.md` is the canonical `## Start every session with the project context` section. It is written in the runner form, `{{RUNNER_CMD}} context`, as is `snippets/global-bootstrap.md`; a team can edit the line to the bare `alignfirst context`. `setup instructions` diagnoses the project's `AGENTS.md` and `CLAUDE.md` against it, with the status `absent`, `current`, `differs`, `ambiguous` or `global`. The comparison covers the heading and the paragraph holding `alignfirst context`, with whitespace normalized and the launcher ignored. `global` applies when the companion registration's `defaultLocation` is `companion`; the command then prints `snippets/global-bootstrap.md` instead.

The same diagnosis feeds the `Instructions` item of the `setup status` report, the `Instructions` step of `setup init`, and the `Instructions` section of `doctor`: `ok` for `current` and `global`, `info` for `absent`, `warn` for `differs` and `ambiguous`.

Changing the snippet's wording turns every existing section into `differs`. This repository's `AGENTS.md` carries the canonical section: `node packages/alignfirst/bin/alignfirst.mjs setup instructions` must report it as current.

## The Assistant Guide

`alignfirst assistant guide` renders a second family of templates, `packages/alignfirst/templates/assistant/`: the entry guide (`playbook/entry.md`), the playbook and its topics under `playbook/`, and the `code` and `project` guides. The renderer is `src/assistant/guide/`; [AlignFirst Assistant Architecture](assistant-architecture.md) describes its topics and variant blocks. Besides the platform, the surface and the harness, a `codingAgent` render carries two session facts: `nonInteractive`, for an assistant that `alignfirst assistant new` started, and `dispatcher`, for one started with `--dispatcher`. Only the first has blocks, `{{#interactive}}` and `{{#nonInteractive}}`. The entry guide routes a session to its entry topic: `working-session`, `channel-handling` or `dispatcher`, the guide of a dispatcher. Its placeholders:

| Placeholder | Rendered as |
| --- | --- |
| `{{CMD}}` | The caller's invocation form, rendered last |
| `{{GUIDE}}` | `<form> assistant guide`, followed by `--channel <surface>` on an OpenClaw surface |
| `{{BACKGROUND_COMMAND_JSON}}` | The JSON string of a quiet background `<form> code new --message-file … --meta …` |
| `{{PROJECTS_ROOT}}` | The `project.root` setting, as written |
| `{{ENTRY_TOPIC}}` | In the entry guide only, the entry topic of a non-interactive run: `dispatcher` for a dispatcher, else `working-session` |

The `code` guide adds the values of the selected profile, such as `{{PROFILE}}` and `{{DEFAULT_MODEL}}`.

`alignfirst watch --guide` renders `templates/watch/guide.md` with the same block renderer, through `renderTemplate`: the platform and harness blocks, and `{{CMD}}`, without `{{GUIDE}}` or a surface. See [Watch Architecture](watch-architecture.md#the-guide).

## The OpenClaw Skill

The OpenClaw material is a separate skill, `skills/alignfirst-openclaw-setup/`, distributed through `npx skills add`. It holds the admin-repository template under `assets/openclaw-assistant-template/`. It keeps its own freshness gate, which compares the installed `metadata.version` with the upstream one: bump that version whenever the skill or its assets change. Its pointers to the setup guide are `npx -y alignfirst setup guide <topic>` commands. It points to no README either: `scripts/test/openclaw-setup-skill-links.test.mjs` checks the skill and its template.
