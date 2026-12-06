---
title: Agent Skills
summary: How the published Agent Skills are generated in a Node.js and a Bun variant from one source each, and the frontmatter contract they keep.
read_when:
  - changing the text of a skill
  - adding or removing a skill
  - changing the skill generator or the skill variants
  - reading `metadata.version` of an installed skill
---

# Agent Skills

The repository publishes Agent Skills through the `skills` CLI (`npx skills add https://github.com/paleo/alignfirst`).

## Generated and Hand-Written Skills

Eleven skills are generated: `alspec`, `alplan`, `al`, `alcatchup`, `alcatchupaad`, `alcatchupspec`, `almerge`, `alreview`, `aldescription`, `alignfirst` and `aligndev`. They run a CLI command, `aligndev` for the `aligndev` skill and `alignfirst` for the others.

Two skills are hand-written, in `skills/` only: `paseo-alignfirst-workspace` and `aligndev-openclaw-setup`. The second keeps its own version rule; see "The OpenClaw Skill" in [setup-guide.md](setup-guide.md).

## Variants

Each generated skill exists in two variants. A skill keeps its `name` and its path `<variant-dir>/<name>/SKILL.md` in both.

| Variant | Directory | Launcher |
| --- | --- | --- |
| Node.js | `skills/` | `npx -y alignfirst` |
| Bun | `skills-variants/bun/` | `bunx --bun alignfirst` |

Each variant ends with a line telling how to switch to the other runtime.

Every `npx` launcher carries `-y`. When stdin is a terminal, `npx` asks for confirmation before installing a missing package. Some agent harnesses, such as Antigravity, run commands in a pseudo-terminal.

The `skills` CLI discovers only `skills/` from the repository root, so the Node.js variant is the default. The Bun variant installs from its tree URL, `https://github.com/paleo/alignfirst/tree/main/skills-variants/bun`. `alignfirst setup guide skills` renders the install command of the caller's runtime (`renderSkillsInstall` in `packages/alignfirst/src/setup/topics.ts`).

## Sources and Generator

The source of a skill is `scripts/skill-sources/<name>.md`. It holds the frontmatter and the body, with `{{CLI}}` in place of each launcher and package, and without the closing runtime line. The name is never `SKILL.md`, so no skill installer discovers a source.

`node scripts/generate-skills.mjs` writes the 22 files. With `--check`, it writes nothing and lists each outdated or missing file, and each `SKILL.md` under `skills-variants/` without a source; it then exits 1. `npm run lint` runs the check.

The generated files are committed. Never edit one: change its source, then regenerate.

## Frontmatter Contract

```yaml
metadata:
  author: Paleo
  version: "4.0.2"
  repository: https://github.com/paleo/alignfirst
```

`version` is set by hand in the source. Bump it when the wording of the skill changes. Keep this shape: `alignfirst` reads it line by line (`findInstalledSkill` in `packages/alignfirst/src/skills.ts`).
