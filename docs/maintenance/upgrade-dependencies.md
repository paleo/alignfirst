---
title: Upgrading Dependencies
read_when:
  - upgrading the dependencies or the local tools
---

# Upgrading Dependencies

Refuse to start when the working tree is dirty: `git status` must report nothing to commit.

A new OpenClaw release also follows [Upgrading OpenClaw](../openclaw-assistant/upgrading-openclaw.md). A new Pi release also follows the checks of [Pi Extensions](../pi-extensions.md#checks).

## Dependency surfaces

- The root and the workspaces of `packages/*` share `package-lock.json`.
- The OpenClaw harness, `openclaw-assistant-tests/`, has its own manifest and lock file. Its `file:vendor/*.tgz` dependencies stay local tarballs, rebuilt from this checkout.
- The fixture application, `openclaw-assistant-tests/projects-fixture/template/`, uses pnpm, at the version of its `packageManager`.

`npm-check-updates` misses the versions written outside the manifests:

- the OpenClaw versions that [Bump the harness pins](../openclaw-assistant/upgrading-openclaw.md#bump-the-harness-pins) lists;
- the Pi host of `scripts/pi-live-acceptance.mjs`, and `PI_HOST_VERSION` in `scripts/release-smoke.mjs`;
- the `markdownlint-cli2` version of the root `lint:md` script;
- the `allowScripts` entries of the root and harness manifests.

## Procedure

npm runs at the version of the [release](../releasing.md#flow), which honors `allowScripts`.

```sh
# Update the `package.json` files. `--dep` leaves out `packageManager` and peer dependencies.
npx --yes npm-check-updates -u --workspaces --root --dep "prod,dev,optional"
(cd openclaw-assistant-tests && npx --yes npm-check-updates -u --dep "prod,dev,optional")
(cd openclaw-assistant-tests/projects-fixture/template && npx --yes npm-check-updates -u --dep "prod,dev,optional")

npx --yes --package=npm@12.2.0 npm install
npm run build
npm run typecheck
npm run lint
npm test

npm run vendor --prefix openclaw-assistant-tests
npx --yes --package=npm@12.2.0 npm install --prefix openclaw-assistant-tests
npm run typecheck --prefix openclaw-assistant-tests
npm test --prefix openclaw-assistant-tests

(cd openclaw-assistant-tests/projects-fixture/template && pnpm install --lockfile-only)

npm run release:smoke -- --cli-only
```

`npm run vendor` packs the local packages into the harness, without Docker. The fixture keeps no `node_modules`: the harness image copies its directory.

`npm test` runs only the light OpenClaw unit suites. When an upgrade affects the OpenClaw packages, also run the relevant parts of `npm run test:openclaw` (see [Offline helper checks](../openclaw-assistant/running-openclaw-tests.md#offline-helper-checks)). After an OpenClaw upgrade, run the harness checks of its guide, and a few representative scenarios only, as [Scenario selection](../openclaw-assistant/running-openclaw-tests.md#scenario-selection) prescribes. After a Pi upgrade, run the full `npm run release:smoke`, which adds the packed Pi extension.

Write a [changeset](../writing-a-changeset.md) for each published package whose dependencies or peer ranges changed.

Rules:

- Upgrade every dependency, major versions included. Before the install, set each [pinned package](#pinned-packages) back to the latest version of its allowed range.
- Update the versions written outside the manifests, listed in [Dependency surfaces](#dependency-surfaces). Search the code for others.
- Keep a dependency used by several packages at the same version everywhere. `npm-check-updates` skips peer dependencies: align their ranges by hand.
- Keep the internal dependencies, such as `@alignfirst/openclaw-channel-mock-core`, at the versions of the local packages. Changesets bumps the versions of this repository's packages: never bump them by hand.
- Move OpenClaw in every place at once, as [Bump the harness pins](../openclaw-assistant/upgrading-openclaw.md#bump-the-harness-pins) prescribes.
- Move the `@earendil-works/pi-*` packages and the Pi host of the scripts together, at one exact version. Their peer ranges stay `*`.
- Leave the Node and npm versions unchanged: `.nvmrc`, `engines`, `packageManager`, the Docker and CI images, and the npm of the release workflow.
- Fix what breaks, in code, configuration or types. Read the migration guide of each new major version.
- When a dependency causes too much trouble, revert it to its previous version and pin it below, with the reason.
- When the reason of a pin no longer holds, remove the pin.
- `allowScripts` approves lifecycle scripts per exact version. When an approved package changes version, read its new lifecycle scripts, then move the version in both manifests. Approve no other package, and keep the disabled scripts disabled.
- Reassess the [known audit exceptions](../openclaw-assistant/upgrading-openclaw.md#known-audit-exceptions) against the new tree. Never run `npm audit fix --force`, and never patch installed files.

## Biome

- When a new Biome version checks more file types, keep the checks on. Exclude only the files that tools write, with negated globs in `files.includes`.
- Keep `"markdown": { "parser": { "frontmatter": true }, "formatter": { "enabled": false } }` in `biome.json`. The Biome Markdown formatter pads every table and has no option for compact tables, so [markdownlint-cli2](#markdown) formats Markdown instead. Once Biome offers compact tables, turn its formatter back on and drop markdownlint-cli2. Keep the front matter parser on: without it, the formatter breaks the YAML front matter of changesets and docs.
- After a Biome upgrade, run `npx biome migrate --write`, then `npm run lint:fix`, and review the result.
- `nursery.noFloatingPromises` stays off while it costs too much. On this repository with Biome 2.6.11, it tripled the peak memory of `biome check .` and multiplied its time by 2.5. At each upgrade, measure both runs with `/usr/bin/time -v`, and set the rule back to `"error"` once its cost is reasonable.

## Markdown

- `npm run lint:md` runs `markdownlint-cli2` through `npx -y`, at the version pinned in the root `package.json`. Bump it by hand to the latest release, then run `npm run lint:fix` and review the result.
- The custom rule of `.markdownlint-cli2.mjs` shortens the table delimiter rows. A tight delimiter row may need a second `npm run lint:fix`.

## Pinned packages

- `@types/node`: the major version of `.nvmrc`.
- `openclaw`: the exact version of the official plugins. See [Upgrading OpenClaw](../openclaw-assistant/upgrading-openclaw.md).
- `zod` in `openclaw-channel-mock-core`: the exact Zod version of the OpenClaw host, as development and peer dependency. See its [compatibility contract](../../packages/openclaw-channel-mock-core/README.md).

## Resetting `node_modules` and the lock file

As a last resort, when the install stays broken, delete the `node_modules` directories and the lock file of the root workspace, then install again. Keep the deletion to these paths: `.local-wt/` holds other worktrees.

```sh
rm -rf node_modules packages/*/node_modules package-lock.json
npx --yes --package=npm@12.2.0 npm install
```

## Local tools

Codex's standalone installation updates with `codex update`; an npm-managed installation updates through npm. Verify `codex --version`, then inspect `codex debug models --bundled`: the model aliases depend on that bundled catalog.

Install the latest Node release of `.nvmrc` with `fnm install <major>`, then check the version that `node --version` reports in the repository.
