# Repository Guidelines

## Start every session with the project context

Run `alignfirst context` from the repository root once, as your first command in the session, whatever the task. It prints the project conventions, the documentation map, and the AlignFirst protocols.

## Tooling

**Package manager**: npm workspaces (root `package.json` declares `"workspaces": ["packages/*"]`).

**Runtime**: Node 26 (`.nvmrc`). ESM only (`"type": "module"`).

**Language**: TypeScript with `strict: true`, `module: NodeNext`. Each package has a `tsconfig.build.json` (emits `dist/`) and a `tsconfig.json` (`noEmit`, includes `src` + `test`).

**Linter / formatter**: Biome (`biome.json` at root) and markdownlint-cli2 for Markdown. `npm run lint` / `npm run lint:fix`. `npm run lint` also checks `docs/` with docmap, and needs the build.

**Test runner**: Vitest (`vitest run`). Per-package: `npm test --workspace <name>`. All packages: `npm test`. Suites that build and spawn real CLIs run separately through `npm run test:integration`. `npm test` covers the light OpenClaw unit suites; the other OpenClaw suites run through `npm run test:openclaw`.

**Model-test policy**: No OpenClaw scenario is run. Make each change as well as possible, including where it affects OpenClaw; we accept the risk for our OpenClaw users and focus on the coding agents. Ordinary automated unit/integration tests and manual CLI checks remain unaffected.

**Development builds**: Never run a build of this repository on the AlignFirst home of the account, `~/.alignfirst`. A live test follows `docs/alignfirst-home.md`.

**Releases**: Changesets (`.changeset/`). Base branch: `main`. Default access: `public`. Stable releases publish from CI through npm trusted publishing — see `docs/releasing.md`. For local opt-in previews, see `docs/publishing-previews.md`.

**Workspace scripts** (root): `build`, `test`, `clear`, `lint`, `lint:fix` — all fan out to packages via `npm run <name> --workspaces --if-present`.

This repository is on _GitHub_.

## Packages

- `alignfirst` — the AlignFirst CLI: protocols, work files, docs, and the AlignFirst Assistant (playbook, coding-agent delegation, project inventory)
- `@alignfirst/docmap` — lightweight documentation system for AI agents and humans
- `@alignfirst/service-openclaw-plugin` — OpenClaw plugin for an assistant, under plugin ID `alignfirst-service`
- `@alignfirst/openclaw-channel-mock-core` — shared library for synthetic OpenClaw channel plugins (bus, actions, factories)
- `@alignfirst/openclaw-slack-mock` — Slack-shaped channel plugin for test scenarios
- `@alignfirst/openclaw-discord-mock` — Discord-shaped channel plugin for test scenarios
- `@alignfirst/openclaw-test` — Dockerised regression-test harness (bus, scenario driver, judge, Compose stack)
- `@alignfirst/workspace` — run multiple git-worktree dev environments side by side

## Skills to read before editing

- TypeScript or JavaScript file: read the `top-down-typescript` skill first (`.agents/skills/top-down-typescript/SKILL.md`).
- Markdown file (docs, skills, any prose): read the `sharp-writing` skill first (`.agents/skills/sharp-writing/SKILL.md`).

## Coding rules

Apply the `top-down-typescript` skill.

- Use UTF-8 encoding with 2-space indentation, 100-char line width.
- Use the semicolon syntax.
- Prefer double quotes `"`.
