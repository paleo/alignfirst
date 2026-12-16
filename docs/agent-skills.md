---
title: Agent Skills
summary: How the CLI ships and manages the Agent Skills, how the published skills are generated in a default and an `npx` variant from one source each, and the frontmatter contract they keep.
read_when:
  - changing the text of a skill
  - adding or removing a skill
  - changing the skill generator or the skill variants
  - changing `alignfirst skills`, the skills step of `install`, `update` or `uninstall`, or `manageSkills`
  - changing the handover from `npx skills`
  - reading `metadata.version` of an installed skill
---

# Agent Skills

The `alignfirst` package ships its skills, and the CLI installs and manages them in the default variant (see "Skill Management"). The repository also publishes them for the `skills` CLI (`npx skills add`), which serves the `npx` variant and `alignfirst-openclaw-setup`.

## Managed and Outside Skills

The CLI manages thirteen skills, in two sets (`DEFAULT_SKILLS` and `OPTIONAL_SKILLS` in `packages/alignfirst/src/skills.ts`):

| Set | Skills |
| --- | --- |
| Default | `alspec`, `alplan`, `al`, `alcatchup`, `alcatchupaad`, `alcatchupspec`, `almerge`, `alreview`, `aldescription`, `alassistant`, `aldispatcher` |
| Optional | `alignfirst`, `paseo-alignfirst-workspace` |

Bare `alignfirst skills install` and `alignfirst skills install --commands` both select the eleven default commands. `--commands` takes no value. Name skills with repeated `--skill <name>` options, positional arguments, or both. With names and no `--commands`, only the named skills are selected. In all cases the CLI also refreshes installed skills and repairs their links.

Each skill except `paseo-alignfirst-workspace` runs a command of the `alignfirst` package. `alassistant` starts the AlignFirst Assistant through `alignfirst assistant guide`. `aldispatcher` runs the same command, and its text carries the user's request to dispatch tickets: the entry guide then routes the session to the dispatcher guide.

`alignfirst-openclaw-setup` stays outside, on `npx skills`. It is hand-written, in `skills/` only. Its assets weigh more than all the templates of the package, and every stored release would carry them. Its freshness gate compares the installed version with `main`, which a skill tied to an npm release cannot follow. See "The OpenClaw Skill" in [setup-guide.md](setup-guide.md).

The former assistant skill `aligndev` is gone from the repository. At a terminal, `npx skills update` therefore offers to remove the copies it installed.

## Variants

Each skill with a launcher exists in two variants. A skill keeps its `name` and its path `<variant-dir>/<name>/SKILL.md` in both.

| Variant | Directory | Launcher |
| --- | --- | --- |
| Default | `skills/` | `alignfirst` |
| `npx` | `skills-variants/npx/` | `npx -y alignfirst` |

The default variant calls the installed CLI (see [cli-installation.md](cli-installation.md)), which installs only that variant. The `npx` variant serves a host without the installed CLI, through `npx skills`. `doctor` counts a skill as runner-free when its `SKILL.md` contains none of `npx`, `bunx`, `pnpm dlx` and `yarn dlx`, anywhere in the text (`findInstalledSkill` in `packages/alignfirst/src/skills.ts`). A default-variant skill must not contain these words, even in prose.

Each skill of the `npx` variant ends with the line "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.". Every `npx` launcher carries `-y`. When stdin is a terminal, `npx` asks for confirmation before installing a missing package. Some agent harnesses, such as Antigravity, run commands in a pseudo-terminal.

The `skills` CLI discovers only `skills/` from the repository root, so `alignfirst-openclaw-setup` installs from `https://github.com/paleo/alignfirst`. The `npx` variant installs from its tree URL, `https://github.com/paleo/alignfirst/tree/main/skills-variants/npx`. `alignfirst setup guide skills` renders the install command of the `npx` variant (`renderNpxSkillsInstall` in `packages/alignfirst/src/setup/topics.ts`).

## Sources and Generator

The source of a skill is `packages/alignfirst/templates/skills/<name>.md`, which the package publishes. It holds the frontmatter and the body, without the closing line. The name is never `SKILL.md`, so no skill installer discovers a source. The generator renders two placeholders:

| Placeholder | Default variant | `npx` variant |
| --- | --- | --- |
| `{{CLI}}` | `alignfirst` | `npx -y alignfirst` |
| `{{RUNTIME}}` | `the AlignFirst CLI` | `Node.js or Bun` |

`{{RUNTIME}}` fills the `compatibility` line. A source without `{{CLI}}`, such as `paseo-alignfirst-workspace`, calls no CLI: the generator writes it to `skills/` only.

`node scripts/generate-skills.mjs` writes the 25 files. With `--check`, it writes nothing and lists each outdated or missing file, and each `SKILL.md` under `skills-variants/` without a source; it then exits 1. `npm run lint` runs the check.

The generated files are committed. Never edit one: change its source, then regenerate.

The CLI renders the default variant of a source the same way at installation time (`renderShippedSkill` in `src/skills/shipped.ts`). Its rendering equals the committed `skills/<name>/SKILL.md`, which `test/skills.test.ts` checks for each managed skill.

## Skill Management

`alignfirst skills install|update|remove` and the skills step of `install`, `update` and `uninstall` share the modules of `packages/alignfirst/src/skills/`:

| Module | Role |
| --- | --- |
| `locations.ts` | The canonical root and the Claude directories |
| `management.ts` | The management state |
| `npx-skills-lock.ts` | Reading the `npx skills` lock |
| `operations.ts` | Writing, linking and removing the skills |
| `report.ts` | The report of an operation |
| `step.ts` | The skills step of a lifecycle command, which skips on an error |
| `update-child.ts` | The `skills update` that `update` runs in the new release |

`src/commands/skills.ts` routes the three commands. A mutation runs under the store lock, which also guards the check of the install. AlignFirst records nothing: the disk is the state.

### Release

The skills follow the release of a global `alignfirst` call: the machine pin `cliVersion`, else the default release. A project pin never applies, and `skills` is exempt from the pin check. Under the store lock, `otherReleaseReason` (`management.ts`) compares that release with the running one. When they differ, `skills install` fails, while `skills update` and the skills step of `install` skip. The check guards against an older `update` child that runs after a newer release became the default, and against an `install` that keeps a newer default release.

### Locations

A skill is installed when its canonical folder `~/.agents/skills/<name>/` holds a `SKILL.md`. Writing a skill deletes that folder and writes it again, when its content differs from the shipped files. Codex, Pi, Grok Build, and the Antigravity App and CLI read `~/.agents/skills/` without links. Grok Build also reads `~/.claude/skills/` and deduplicates by name. The standalone Antigravity IDE reads `~/.gemini/config/skills/`, which the CLI leaves alone.

Each Claude directory gets a relative symlink `<dir>/skills/<name>` to the canonical folder. The Claude directories are `~/.claude`, `CLAUDE_CONFIG_DIR` of the environment, and the directory of each `claude` profile of `code.profiles`, disabled or not: each when it exists, once per real path. Linking keeps a correct link and replaces anything else at the link path. The report names each deleted folder or file as `deleted the folder`: the copies of `npx skills` in copy mode are such folders. Removal also deletes the symlink that `npx skills` left in `~/.gemini/config/skills/`.

### Management State

`skillsManagementOf` (`management.ts`) computes the state that every flow obeys:

| State | Condition | Effect |
| --- | --- | --- |
| `disabled` | `manageSkills` is `false` in `~/.alignfirst/settings.json` | `skills install` and `skills remove` fail; the other flows skip the skills |
| `conflict` | The `npx skills` lock holds an entry of a managed skill | `skills install` and `skills remove` fail; lifecycle commands and `skills update` leave the skills untouched |
| `managed` | Otherwise | Every flow applies |

An invalid `manageSkills` never counts as `true`: the `skills` commands fail, and the lifecycle commands skip their skills step. The settings load prints the diagnostic; the skills flows add only the consequence.

In the `managed` state, while no command skill is installed, `skills update` and `doctor` warn with the command to install them, and a plain `install` gives it as a next step. This catches a CLI installed without `--with-skills`, or upgraded from a release without the skills step.

The lock is `$XDG_STATE_HOME/skills/.skill-lock.json` when `XDG_STATE_HOME` is set, else `~/.agents/.skill-lock.json`. An entry of a managed skill has its name as key, whatever its `source`: a same-named skill of another repository is a conflict too. The entries of `alignfirst-openclaw-setup` and of the former `aligndev` create no conflict. Only a missing lock counts as absent: an unreadable or malformed lock fails the `skills` commands, skips the lifecycle steps, and is a warning in `doctor`.

### Handover from `npx skills`

AlignFirst reads the `npx skills` lock and never writes it. `describeConflict` in `management.ts` provides the diagnostic for `doctor`, `setup status`, `install`, `skills update`, and the `skills install` and `skills remove` errors. The CLI updater relays the incoming release's diagnostic. When a machine pin selects a different release, the updater reports the conflict without migration commands; see [Updater](cli-installation.md#updater). `uninstall` reports why it skipped the skills. During a conflict, the inspection still reports installed versions and missing skills, but omits external update advice.

AlignFirst prints two commands for the user to run. For example, if a default skill and both optional skills are tracked from `paleo/alignfirst`:

```sh
npx -y skills remove --global --yes paleo/alignfirst
alignfirst skills install --commands --skill alignfirst --skill paseo-alignfirst-workspace
```

A conflicting entry whose source is exactly `paleo/alignfirst` adds that positional source to the removal command. This removes every skill from the source, including `alignfirst-openclaw-setup` if installed. AlignFirst does not reinstall the OpenClaw skill. If no conflicting entry uses that source, the command lists only names. Any conflicting skill named for removal is replaced by AlignFirst. The removal command also lists tracked `aligndev` if the source does not already cover it. For `skills remove`, pass the source positionally; `--source` applies to `skills update`.

The install command combines the conflicting names with any skills requested by the caller. Any default member selects the full set: use bare `skills install` for defaults alone, or add `--commands` when also naming optional skills. For optional skills alone, omit `--commands`. Repeat `--skill` once per selected optional skill, in `OPTIONAL_SKILLS` order. Neither `aligndev` nor `alignfirst-openclaw-setup` is selected for reinstallation.

To keep `npx skills` instead, set `"manageSkills": false` in `~/.alignfirst/settings.json`. After a migration, following the `--discover` tip from `npx skills update` for these managed skills brings the conflict back.

### Report

Every operation prints a report on stdout (`writeSkillsReport`): each skill with its outcome and canonical folder; each Claude directory with its link outcomes and the source that names it, such as `profile work`; the agents that need no link; and each skipped item with its reason. Changes prompt a restart reminder unless a linked install supplies one in its onboarding prompt. Warnings go to stderr.

A directory that refuses the write fails a `skills` command. In `install`, `update` and `uninstall`, it is a warning.

## Frontmatter Contract

```yaml
metadata:
  author: Paleo
  version: "5.0.0"
  repository: https://github.com/paleo/alignfirst
```

`version` is set by hand in the source. Bump it when the wording of the skill changes. Without a CLI install, or outside the `managed` state, `doctor` warns about a command skill below major 5 (`describeInstalledSkill` in `packages/alignfirst/src/inspection.ts`): a major bump of the sources moves that threshold too. In the managed state, `doctor` compares each installed skill with the shipped text instead (`isSkillCurrent` in `src/skills/operations.ts`). Keep this shape: `alignfirst` reads it line by line (`findInstalledSkill` in `packages/alignfirst/src/skills.ts`).
