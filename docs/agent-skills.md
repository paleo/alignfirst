---
title: Agent Skills
summary: How the published Agent Skills are generated in four variants from one source each, and the frontmatter contract they keep.
read_when:
  - changing the text of a skill
  - adding or removing a skill
  - changing the skill generator or the skill variants
  - reading `metadata.version` or `metadata.cli-version` of an installed skill
---

# Agent Skills

The repository publishes Agent Skills through the `skills` CLI (`npx skills add https://github.com/paleo/alignfirst`).

## Generated and Hand-Written Skills

Eleven skills are generated: `alspec`, `alplan`, `al`, `alcatchup`, `alcatchupaad`, `alcatchupspec`, `almerge`, `alreview`, `aldescription`, `alignfirst` and `aligndev`. They run a CLI command, `aligndev` for the `aligndev` skill and `alignfirst` for the others.

Two skills are hand-written, in `skills/` only, with unpinned commands: `paseo-alignfirst-workspace` and `aligndev-openclaw-setup`. The second keeps its own version rule; see "The OpenClaw Skill" in [setup-guide.md](setup-guide.md).

## Variants

Each generated skill exists in four variants. A skill keeps its `name` and its path `<variant-dir>/<name>/SKILL.md` in every variant.

| Variant | Directory | Launcher |
| --- | --- | --- |
| Pinned, Node.js | `skills/` | `npx alignfirst@<v>` |
| Pinned, Bun | `skills-variants/bun/` | `bunx --bun alignfirst@<v>` |
| Unpinned, Node.js | `skills-variants/unpinned/` | `npx -y alignfirst` |
| Unpinned, Bun | `skills-variants/bun-unpinned/` | `bunx --bun alignfirst` |

`<v>` is the `version` of `packages/alignfirst/package.json`, or of `packages/aligndev/package.json` for the `aligndev` skill. Each variant ends with a line telling how to switch to the other runtime.

The `skills` CLI discovers only `skills/` from the repository root, so the pinned Node.js variant is the default. Another variant installs from its tree URL, such as `https://github.com/paleo/alignfirst/tree/main/skills-variants/bun`. `alignfirst setup guide skills` renders the install command of the caller's runtime (`renderSkillsInstall` in `packages/alignfirst/src/setup/topics.ts`).

## Sources and Generator

The source of a skill is `scripts/skill-sources/<name>.md`. It holds the frontmatter and the body, with `{{CLI}}` in place of each launcher and package, and without the closing runtime line. The name is never `SKILL.md`, so no skill installer discovers a source.

`node scripts/generate-skills.mjs` writes the 44 files. With `--check`, it writes nothing and lists each outdated or missing file, and each `SKILL.md` under `skills-variants/` without a source; it then exits 1. `npm run lint` runs the check.

The generated files are committed. Never edit one: change its source, then regenerate. The release step regenerates them with the new versions; see [releasing.md](releasing.md).

## Frontmatter Contract

```yaml
metadata:
  author: Paleo
  version: "5.0.0"
  cli-version: "0.23.1"
  repository: https://github.com/paleo/alignfirst
```

- `version` is set by hand in the source. Bump it when the wording of the skill changes.
- `cli-version` holds `<v>`, quoted, on the line after `version`. Only the pinned variants carry it.

Keep this shape: the CLI reads these fields line by line (`readSkillVersion` in `packages/alignfirst/src/skills.ts`).
