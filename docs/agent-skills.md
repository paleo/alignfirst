---
title: Agent Skills
summary: How the skills are written, generated in two variants, and managed by the CLI.
read_when:
  - changing a skill or the skill generator
  - changing how the CLI installs, updates or removes the skills
  - handing the skills over from `npx skills`
---

# Agent Skills

The `alignfirst` package ships its skills, and the CLI installs them and keeps them current. The repository also publishes them for the `skills` CLI (`npx skills add`).

## Managed and Outside Skills

The CLI manages two sets: `COMMAND_SKILLS` and `OPTIONAL_SKILLS` in `packages/alignfirst/src/skills.ts`. The command skills are those that only a human invokes: the nine protocol skills and `alassistant`. A bare `alignfirst skills install` installs them together, and `alassistant` alone is a complete setup. An optional skill is installed only when named. Once installed, every managed skill is updated alike. A write of the skills removes the installed skills of `RETIRED_SKILLS`, which the release no longer ships.

`alignfirst-openclaw-setup` stays outside, on `npx skills`. It is hand-written, in `skills/` only. Its assets weigh more than all the templates of the package, and every stored release would carry them. Its freshness gate compares the installed version with `main`, which a skill tied to an npm release cannot follow. See "The OpenClaw Skill" in [setup-guide.md](setup-guide.md).

## Variants

Each skill with a launcher exists in two variants. A skill keeps its `name` and its path `<variant-dir>/<name>/SKILL.md` in both.

| Variant | Directory | Launcher | Installed by |
| --- | --- | --- | --- |
| Default | `skills/` | `alignfirst` | The installed CLI (see [cli-installation.md](cli-installation.md)) |
| `npx` | `skills-variants/npx/` | `npx -y alignfirst` | `npx skills`, on a host without the installed CLI |

`doctor` counts a skill as runner-free when its `SKILL.md` names no package runner, anywhere in the text (`PACKAGE_RUNNER_PATTERN` in `packages/alignfirst/src/skills.ts`). A default-variant skill must name none, even in prose.

Every `npx` launcher carries `-y`. When stdin is a terminal, `npx` asks for confirmation before it installs a missing package. Some agent harnesses, such as Antigravity, run commands in a pseudo-terminal.

The `skills` CLI discovers only `skills/` at the root of a repository. `alignfirst-openclaw-setup` thus installs from the repository URL, and the `npx` variant from the tree URL of `skills-variants/npx` (`renderNpxSkillsInstall` in `packages/alignfirst/src/setup/topics.ts`).

## Sources and Generator

The source of a skill is `packages/alignfirst/templates/skills/<name>.md`, which the package publishes. Its name is never `SKILL.md`, so no skill installer discovers a source. A source writes `{{CLI}}` for the launcher and `{{RUNTIME}}` in its `compatibility` line. A source without `{{CLI}}` calls no CLI, and gets the default variant only.

To change a skill:

1. Edit its source. Bump `metadata.version` when the wording changes (see "Frontmatter Contract").
2. Run `node scripts/generate-skills.mjs`. It renders both variants and appends the Bun line to the `npx` variant. `npm run lint` runs it with `--check`, which fails on an outdated or missing file, and on a `SKILL.md` under `skills-variants/` without a source.
3. Commit the generated files. Never edit one by hand.

The CLI renders the default variant again at installation time (`packages/alignfirst/src/skills/shipped.ts`). `packages/alignfirst/test/skills.test.ts` checks that its rendering equals the committed `skills/<name>/SKILL.md` of each managed skill.

## Skill Management

`packages/alignfirst/src/commands/skills.ts` routes `alignfirst skills install|update|remove`. These commands and the skills step of `install`, `update` and `uninstall` share the modules of `packages/alignfirst/src/skills/`:

| Module | Role |
| --- | --- |
| `locations.ts` | The canonical root and the Claude directories |
| `management.ts` | The management state, the release check, the migration diagnostic |
| `npx-skills-lock.ts` | Reading the `npx skills` lock |
| `operations.ts` | Writing, linking and removing the skills |
| `shipped.ts` | The default variant of a source |
| `report.ts` | The report of an operation |
| `step.ts` | The skills step of a lifecycle command |
| `update-child.ts` | The `skills update` that `update` runs in the new release |

A mutation runs under the store lock. AlignFirst records nothing: the disk is the state. An error fails a `skills` command, while the skills step of a lifecycle command only skips or warns.

### Release

The skills follow the release of a global `alignfirst` call: the machine pin `cliVersion`, else the default release. The pins of [every AlignFirst home](alignfirst-home.md#two-scopes) count, so two different pins freeze the skills. A project pin never applies. Another running release leaves the skills alone (`otherReleaseReason` in `management.ts`): `skills install` fails, while `skills update` and `install --with-command-skills` skip. This guards against an older `update` child that runs after a newer release became the default. It also guards against an `install` that keeps a newer default release.

### Locations

A skill is installed when its canonical folder `~/.agents/skills/<name>/` holds a `SKILL.md`. AlignFirst owns that folder: a write replaces it whole when it differs from the shipped text.

Codex, Pi, Grok Build, and the Antigravity App and CLI read `~/.agents/skills/` without links. Grok Build also reads `~/.claude/skills/`, and deduplicates by name. Each Claude directory (`resolveClaudeDirectories` in `locations.ts`, with the profiles of all AlignFirst homes) gets a relative symlink `<dir>/skills/<name>` to the canonical folder. Linking replaces anything else at the link path, such as a copy that `npx skills` made in copy mode.

The standalone Antigravity IDE reads `~/.gemini/config/skills/`. The CLI writes nothing there. Removal deletes only the links that `npx skills` left there to the canonical folders.

### Management State

`skillsManagementOf` (`management.ts`) computes the state that every flow obeys:

| State | Condition | Effect |
| --- | --- | --- |
| `disabled` | `manageSkills` is `false` in the `settings.json` of an [AlignFirst home](alignfirst-home.md#two-scopes) of the account | `skills install` and `skills remove` fail; the other flows skip the skills |
| `conflict` | The `npx skills` lock holds an entry of a managed or retired skill | `skills install` and `skills remove` fail; the other flows leave the skills untouched |
| `managed` | Otherwise | Every flow applies |

An invalid `manageSkills`, or an unreadable or malformed lock, never counts as `managed`, in any AlignFirst home: the `skills` commands fail, the lifecycle steps skip, and `doctor` warns. Only a missing lock counts as absent.

In the `managed` state, while no command skill is installed, `skills update` and `doctor` warn with the command to install them. A plain `install` gives it as a next step. This catches a CLI installed without `--with-command-skills`. Once one of the nine is installed, `doctor` reports each missing command skill (`missingCommandSkills` in `skills.ts`).

### Handover from `npx skills`

AlignFirst reads the `npx skills` lock and never writes it. An entry whose key names a managed or retired skill is a conflict, whatever its source. `describeConflict` (`management.ts`) writes the migration diagnostic. `doctor`, `setup status`, `install`, `skills update`, and the errors of `skills install` and `skills remove` print it. The [updater](cli-installation.md#updater) relays it from the incoming release.

The diagnostic lists the conflicting entries and gives two commands: `npx skills remove` of the source `paleo/alignfirst`, then the `alignfirst skills install` of the same skills. The removal targets the source, so it also removes `alignfirst-openclaw-setup`. A managed name installed from another repository stays, and so does its conflict. When the reinstall would fail after the removal, the diagnostic gives the reason and its fix instead.

To keep `npx skills` instead, set `"manageSkills": false` in the same `settings.json`. After a migration, following the `--discover` tip of `npx skills update` for these skills brings the conflict back.

## Frontmatter Contract

```yaml
metadata:
  author: Paleo
  version: "5.0.0"
  repository: https://github.com/paleo/alignfirst
```

`version` is set by hand in the source. In the `managed` state, `doctor` compares each installed skill with the shipped text (`isSkillCurrent` in `operations.ts`). Otherwise, it warns about a command skill or `alignfirst` below the major of its own source (`describeInstalledSkill` in `packages/alignfirst/src/inspection.ts`). Keep this shape: `findInstalledSkill` (`skills.ts`) reads it line by line.
