---
title: Agent Skills
summary: How the published Agent Skills are generated in a default and an `npx` variant from one source each, and the frontmatter contract they keep.
read_when:
  - changing the text of a skill
  - adding or removing a skill
  - changing the skill generator or the skill variants
  - reading `metadata.version` of an installed skill
---

# Agent Skills

The repository publishes Agent Skills through the `skills` CLI (`npx skills add https://github.com/paleo/alignfirst`).

## Generated and Hand-Written Skills

Thirteen skills are generated: `alspec`, `alplan`, `al`, `alcatchup`, `alcatchupaad`, `alcatchupspec`, `almerge`, `alreview`, `aldescription`, `alignfirst`, `alassistant`, `aldispatcher` and `aligndev`. Each runs a command of the `alignfirst` package. `alassistant` starts the AlignFirst Assistant through `alignfirst assistant guide`. `aldispatcher` runs the same command, and its text carries the user's request to dispatch tickets: the entry guide then routes the session to the dispatcher guide. `aligndev` is the final version of the former assistant skill: it sends the agent to `alignfirst setup guide` to replace it with `alassistant`, and stays in the repository until version 1, outside the default installation.

Two skills are hand-written, in `skills/` only: `paseo-alignfirst-workspace` and `alignfirst-openclaw-setup`. The second keeps its own version rule; see "The OpenClaw Skill" in [setup-guide.md](setup-guide.md).

## Variants

Each generated skill exists in two variants. A skill keeps its `name` and its path `<variant-dir>/<name>/SKILL.md` in both.

| Variant | Directory | Launcher |
| --- | --- | --- |
| Default | `skills/` | `alignfirst` |
| `npx` | `skills-variants/npx/` | `npx -y alignfirst` |

The default variant calls the installed CLI (see [cli-installation.md](cli-installation.md)). `doctor` counts a skill as runner-free when its `SKILL.md` contains none of `npx`, `bunx`, `pnpm dlx` and `yarn dlx`, anywhere in the text (`findInstalledSkill` in `packages/alignfirst/src/skills.ts`). A default-variant skill must not contain these words, even in prose.

`aligndev` keeps the runner form in both variants, since its reader has not installed the CLI.

A skill that names `npx -y` ends with the line "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.": the whole `npx` variant, and `aligndev`. Every `npx` launcher carries `-y`. When stdin is a terminal, `npx` asks for confirmation before installing a missing package. Some agent harnesses, such as Antigravity, run commands in a pseudo-terminal.

The `skills` CLI discovers only `skills/` from the repository root, so the default variant installs from `https://github.com/paleo/alignfirst`. The `npx` variant installs from its tree URL, `https://github.com/paleo/alignfirst/tree/main/skills-variants/npx`. `alignfirst setup guide skills` and `alignfirst install` render the install command of the default variant (`renderSkillsInstall` in `packages/alignfirst/src/setup/topics.ts`).

## Sources and Generator

The source of a skill is `scripts/skill-sources/<name>.md`. It holds the frontmatter and the body, without the closing line. The name is never `SKILL.md`, so no skill installer discovers a source. The generator renders three placeholders:

| Placeholder | Default variant | `npx` variant |
| --- | --- | --- |
| `{{CLI}}` | `alignfirst` | `npx -y alignfirst` |
| `{{RUNNER_CLI}}` | `npx -y alignfirst` | `npx -y alignfirst` |
| `{{RUNTIME}}` | `the AlignFirst CLI` | `Node.js or Bun` |

A source holds `{{CLI}}` or `{{RUNNER_CLI}}`. `{{RUNNER_CLI}}` serves `aligndev`; `{{RUNTIME}}` fills the `compatibility` line.

`node scripts/generate-skills.mjs` writes the 26 files. With `--check`, it writes nothing and lists each outdated or missing file, and each `SKILL.md` under `skills-variants/` without a source; it then exits 1. `npm run lint` runs the check.

The generated files are committed. Never edit one: change its source, then regenerate.

## Frontmatter Contract

```yaml
metadata:
  author: Paleo
  version: "5.0.0"
  repository: https://github.com/paleo/alignfirst
```

`version` is set by hand in the source. Bump it when the wording of the skill changes. `doctor` warns about a command skill below major 5 (`describeInstalledSkill` in `packages/alignfirst/src/inspection.ts`): a major bump of the sources moves that threshold too. Keep this shape: `alignfirst` reads it line by line (`findInstalledSkill` in `packages/alignfirst/src/skills.ts`).
