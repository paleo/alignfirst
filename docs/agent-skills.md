---
title: Agent Skills
summary: How the published Agent Skills are generated in four variants from one source each, the frontmatter contract they keep, and how the CLIs react to a pinned version that differs from theirs.
read_when:
  - changing the text of a skill
  - adding or removing a skill
  - changing the skill generator or the skill variants
  - reading `metadata.version` or `metadata.cli-version` of an installed skill
  - changing the version mismatch check, `~/.alignfirst/settings.json` or `~/.alignfirst/state.json`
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

The pinned Node.js launcher omits `-y`, because Snyk flags `npx -y` in a skill as critical (finding E004). Without a terminal, which is how agent harnesses run commands, `npx` installs a missing version silently. In an interactive terminal, it asks for confirmation after each release.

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

Keep this shape: the CLIs read these fields line by line (`findInstalledSkill` in `packages/docmap/src/skills.ts`).

## Version Mismatch

A pinned skill launches one CLI version, while the commands printed by the CLI stay unpinned. One session can then run two versions. Each CLI compares them at start, in `checkPinnedVersion` (`packages/docmap/src/version-mismatch.ts`). No code makes a registry request.

### Detection

- **Running version** — the version of the executing CLI.
- **Pinned version** — the `cli-version` of the first skill, in list order, installed with a pin in the global skill roots. `alignfirst` reads its nine command skills, then the `alignfirst` skill. `aligndev` reads the `aligndev` skill.

The check runs only when the CLI is launched through a package runner (`invocation.launcher === "packageRunner"`). It is skipped when no pinned skill is installed and when the running version is a prerelease. `--version` and `--help` return before it.

### Setting

The user file `~/.alignfirst/settings.json` holds `versionMismatch`:

- `"updateSkills"`, the default — when the running version is newer, start a skills update in the background. A newer pin triggers nothing.
- `"error"` — on any difference, stop before the command runs. The message names both versions, the pinned global install (`npm install -g <package>@<pinned>`) and the skills update command.
- `"ignore"` — no check.

An unknown key produces a warning. A file that is not a JSON object, or an invalid value, is an error that names the file. `alignfirst doctor` and `alignfirst setup` still run the check, but never stop on a mismatch and turn a settings error into a warning.

### Background Update

The update is a detached child with ignored stdio: `skills update --global --yes --source paleo/alignfirst` (`SKILLS_UPDATE_ARGS`), through the runner of the current invocation. The command is never delayed, its output is unchanged, and failures are silent.

The check thus doubles as the skills updater. Running a CLI newer than the pin brings the installed skills up to the latest release.

Attempts are recorded per package in `~/.alignfirst/state.json`, shared by both CLIs. An attempt starts only when all of these hold:

- the record of this package holds fewer than three attempts for the running version (a record for another version counts as empty);
- fifteen minutes have passed since the latest attempt of either package;
- the state file was written with the new attempt, through a temporary file and a rename.

An exclusive lock file, `~/.alignfirst/state.json.lock`, serializes this decision across CLIs starting at the same time. A start that finds the lock held skips the update. A lock older than one minute comes from a crashed process and is replaced.

A missing, unreadable or invalid state file counts as empty. A rewrite keeps the other package's record.

### Shared Modules

`aligndev` does not depend on `alignfirst`, so the shared code lives in `@alignfirst/docmap`, as dependency-free subpath exports: `skills` (skill roots, frontmatter reading, the `skills` launcher), `version-mismatch` (the check, the settings and the state) and `settings-warning`. Each CLI exposes a `startSkillsUpdate` option on `main`, so no test spawns a real update.

`alignfirst doctor` shows the pin of each installed skill, or `unpinned`. It warns when the pin of a command skill or of the `alignfirst` skill differs from the running version. The `aligndev` skill pins an `aligndev` version: its pin is shown without comparison.
