---
title: Upgrading Dependencies
read_when:
  - upgrading or updating dependencies
  - updating the local Codex CLI or Node 26 runtime
---

# Upgrading Dependencies

Refuse to start when the working tree is dirty: `git status` must report nothing to commit.

A new OpenClaw release also follows [Upgrading OpenClaw](../openclaw-assistant/upgrading-openclaw.md). A new Pi release also follows the checks of [Pi Extensions](../pi-extensions.md#checks).

## Dependency surfaces

- The root and the workspaces of `packages/*` share `package-lock.json`.
- The OpenClaw harness, `openclaw-assistant-tests/`, has its own manifest and lock file. Its `file:vendor/*.tgz` dependencies stay local tarballs, rebuilt from this checkout.
- The fixture application, `openclaw-assistant-tests/projects-fixture/template/`, uses pnpm, at the version of its `packageManager`.
- Versions written outside the manifests: the three `npm:@openclaw/<plugin>@<version>` installs of `openclaw-assistant-tests/Dockerfile`, the OpenClaw of `scripts/cli-runtimes.mjs`, the Pi host of `scripts/pi-live-acceptance.mjs` and the `PI_HOST_VERSION` of `scripts/release-smoke.mjs`, the Zod version named in `packages/openclaw-channel-mock-core/README.md`, the `markdownlint-cli2` version of the root `lint:md` script, and the `allowScripts` entries of the two npm manifests.

## Procedure

npm runs at version 12.2.0, as in the [release](../releasing.md#flow): it honors `allowScripts`.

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

`npm run vendor` builds and packs the local packages into the harness, without Docker. `npm test` runs only the light OpenClaw unit suites; when an upgrade affects the OpenClaw packages, also run the relevant parts of `npm run test:openclaw` (see [Offline helper checks](../openclaw-assistant/running-openclaw-tests.md#offline-helper-checks)). The fixture keeps no `node_modules`: the harness image copies its directory. After a Pi upgrade, run the full `npm run release:smoke`: it adds the packed Pi extensions. After an OpenClaw upgrade, run the harness checks of its guide, and a few representative scenarios only, as [Scenario selection](../openclaw-assistant/running-openclaw-tests.md#scenario-selection) prescribes.

Write a [changeset](../writing-a-changeset.md) for each published package whose dependencies or peer ranges changed.

Rules:

- Upgrade every dependency, major versions included. Set each [pinned package](#pinned-packages) back to the latest version of its allowed range before the install.
- Update the versions written outside the manifests, listed in [Dependency surfaces](#dependency-surfaces). Search the code for others: `npm-check-updates` does not see them.
- Keep a dependency used by several packages at the same version everywhere. `npm-check-updates` skips peer dependencies: align their ranges by hand.
- Keep the internal dependencies, such as `@alignfirst/openclaw-channel-mock-core`, at the versions of the local packages. Never bump this repository's package versions by hand: Changesets does it.
- Move OpenClaw in every place at once: the exact pin of the harness, its Dockerfile plugin installs, the development dependencies of the packages, and `scripts/cli-runtimes.mjs`. The official plugins require the OpenClaw version they ship with. The `peerDependencies` of `service-openclaw-plugin` and `openclaw-channel-mock-core` cap the month: move the cap when a release starts a new month.
- Move the `@earendil-works/pi-*` packages and the Pi host of the scripts together, at one exact version. Their peer ranges stay `*`.
- Leave the Node and npm versions unchanged: `.nvmrc`, `engines`, `packageManager`, the Docker and CI images, and the npm 12.2.0 of the release workflow.
- Fix what breaks, in code, configuration or types. Read the migration guide of each new major version.
- When a dependency causes too much trouble, revert it to its previous version and pin it below, with the reason.
- When the reason of a pin no longer holds, remove the pin.
- `allowScripts` approves lifecycle scripts per exact version. When an approved package changes version, read its new lifecycle scripts, then move the version in both manifests. Approve no other package, and keep the disabled scripts disabled.
- Reassess the [known audit exceptions](../openclaw-assistant/upgrading-openclaw.md#known-audit-exceptions) against the new tree. Never run `npm audit fix --force`, and never patch installed files.

## Biome

- When a new Biome version checks more files, as 2.6 did with Markdown and YAML, keep the checks on. Exclude only the files that tools write, with negated globs in `files.includes`.
- Keep `"markdown": { "parser": { "frontmatter": true }, "formatter": { "enabled": false } }` in `biome.json`. The Biome Markdown formatter pads every table and has no option for compact tables, so [markdownlint-cli2](#markdown) formats Markdown instead. Once Biome offers compact tables, turn its formatter back on and drop markdownlint-cli2. The front matter parser must stay on then: without it, the formatter breaks the YAML front matter of changesets and docs.
- Run `npx biome migrate --write` after a Biome upgrade, then `npm run lint:fix`, and review the result.
- `nursery.noFloatingPromises` is off for now, waiting for a Biome fix. With Biome 2.6.11 on 740 files, the rule raises the peak memory of `biome check .` from 149 MB to 459 MB and its time from 0.48 s to 1.2 s. At each upgrade, measure both runs with `/usr/bin/time -v`, and set the rule back to `"error"` once its cost is reasonable.

## Markdown

- `npm run lint:md` runs `markdownlint-cli2` through `npx -y`, at the version pinned in the root `package.json`. `npm-check-updates` does not see it: bump it by hand to the latest release, then run `npm run lint:fix` and review the result.
- `.markdownlint-cli2.mjs` holds the rules and a custom rule that shortens table delimiter rows to `---`. A tight delimiter row may need a second `npm run lint:fix`.
- The config leaves out tool-written files (`CHANGELOG.md`, changesets) and the guide templates of `packages/*/templates`, whose `{{#section}}` markers are not plain Markdown.

## Pinned packages

- `@types/node`: `26.x`. It follows the Node version of `.nvmrc`.
- `openclaw`: `2026.10.9`, exact in every place, which also keeps npm off the `extended-stable` line. OpenClaw 2026.11 retires `agents.defaults.heartbeat` in favor of editable automations, and requires a migration of the plugin policy for Skill Workshop: the gateway refuses the configuration of the plugin integration tests, and the harness configuration sets the same key. The deployment seed and the `alignfirst code` completion wake rely on the heartbeat, so the move belongs to a dedicated [OpenClaw upgrade](../openclaw-assistant/upgrading-openclaw.md).
- `zod` in `openclaw-channel-mock-core`: the exact Zod version of the OpenClaw host, as development and peer dependency, even when a newer Zod exists. See its [compatibility contract](../../packages/openclaw-channel-mock-core/README.md).

## Resetting `node_modules` and the lock file

As a last resort, when the install stays broken, delete the `node_modules` directories and the lock file of the root workspace, then install again. Keep the deletion to these paths: `.local-wt/` holds other worktrees.

```sh
rm -rf node_modules packages/*/node_modules package-lock.json
npx --yes --package=npm@12.2.0 npm install
```

## Local tools

Codex's standalone installation updates with `codex update`; an npm-managed installation updates through npm. Verify `codex --version`, then inspect `codex debug models --bundled`: model aliases depend on that bundled catalog.

Install the latest Node 26 release with `fnm install 26`, then check the version that `node --version` reports in the repository.
