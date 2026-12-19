---
title: Running the OpenClaw Tests
summary: Run the AlignFirst Assistant's OpenClaw harness, choose its scenarios, and run the offline OpenClaw suites.
read_when:
  - running or choosing OpenClaw scenarios for the AlignFirst Assistant
  - changing the OpenClaw harness, its scenarios or its fixtures
---

# Running the OpenClaw Tests

[`openclaw-assistant-tests/`](../../openclaw-assistant-tests/) is the AlignFirst Assistant's regression harness, run by hand. It is a consumer of the `@alignfirst/openclaw-*` packages, with its own lockfile, outside the root npm workspaces. It tests the `myassistant` reference workspace against the real `alignfirst` CLI of this checkout, with mocked coding agents and fixture projects.

The [package README](../../packages/openclaw-test/README.md) holds the generic commands and the scenario API, and [OpenClaw Test Harness Architecture](./openclaw-test-architecture.md) the internals. Run the commands below from `openclaw-assistant-tests/` unless stated otherwise. To drive the gateway by hand, see [Manual Gateway Sandbox](./manual-gateway-sandbox.md).

## Install and run

```sh
cp .env.local.example .env.local
# Fill in the keys, model IDs, OPENCLAW_CODEX_HOME and CODING_AGENT (see Configuration).

# Create bind-mount outputs as your user so Docker does not create root-owned directories.
mkdir -p artifacts .gateway-logs

# Build the real alignfirst CLI the gateway runs.
npm run build --prefix ..

# Build and pack local packages, install them, then build the harness image.
npm run env:build
npm run env:up
npm run e2e -- --channel slack-mock A03-question
npm run env:down
```

Never delete `artifacts/` or `.gateway-logs/`. Each run lands in its own timestamped subdirectory, so earlier runs stay available.

Use the repository's Node 26 and the npm invocation of [Releasing](../releasing.md#flow). The `allowScripts` lists of the root and harness manifests approve only the reviewed OpenClaw and esbuild versions. GenAI's no-op script and protobufjs's warning-only script stay disabled. Re-review both lists when these versions change.

## Configuration

`.env.local.example` documents each variable. Conversation-model tests use Terra only, with Haiku through OpenRouter as judge.

Terra runs on a ChatGPT/Codex subscription, read from the file-backed Codex home that `OPENCLAW_CODEX_HOME` names. Create a dedicated login, so that test authentication stays apart from your own Codex session:

```sh
mkdir -p .codex-home
CODEX_HOME="$PWD/.codex-home" codex login --device-auth
CODEX_HOME="$PWD/.codex-home" codex login status
```

Then set `OPENCLAW_CODEX_HOME` in `.env.local` to the absolute path of `.codex-home`. Repeat the login when the stored access token expires.

At each start, `openclaw-assistant-tests/scripts/gateway-entrypoint.sh` imports that credential into OpenClaw's auth store. A failed import is reported and the gateway still starts. For Terra acceptance, fix that failure before running scenarios. The comments of the harness `Dockerfile` explain its OpenClaw repair steps and why the plugin installs share one layer. Recheck them, and the credential import, when the OpenClaw pin changes.

`ALIGNFIRST_REPO_DIR` mounts this checkout read-only into the gateway, and `alignfirst` runs from it: build it first. The guide templates are read at runtime, so a playbook edit applies to the next cell without a rebuild. The workspace directory is mounted too, and each worker refreshes its copy before every cell.

`CODING_AGENT` selects the mocked coding agent, independently of the conversation model. At each start, the gateway writes the AlignFirst settings from it (`openclaw-assistant-tests/scripts/coding-agent-settings.ts`): a `mock-agent` profile, which the `openclaw` profile selects. `claude`, `codex` and `pi` all resolve to the mock, so no real coding agent or credential is needed.

## Shared-daemon isolation

On a shared Docker daemon, the stock CLI collides with other users. It writes the base tag `paleo/openclaw-test-base:<package-version>` and derives the worker projects from the consumer's directory name, and exporting `OPENCLAW_TEST_BASE_TAG` or `COMPOSE_PROJECT_NAME` changes neither. For concurrent acceptance, use a disposable consumer copy with a unique directory name, and replace `env build`, `env up` and `run` with manual builds and raw Compose.

Prepare the copy: copy `.dockerignore` before any private environment file, and keep credential stores outside the build context. Copy the non-secret inputs and the vendor tarballs, then run the reviewed `npm ci`. Never run the copy's vendor script: it resolves the repository relative to its own location.

1. Choose a nonce-qualified base tag, a unique consumer image and an explicit unique Compose project, for example `acceptance-<nonce>`, `openclaw-<nonce>:acceptance` and `openclaw-<nonce>-w1`. Keep the package versions unchanged.
2. Before any Compose command, export absolute `OPENCLAW_TEST_PROJECT_DIR`, `OPENCLAW_TEST_PACKAGE_DIR`, the workspace, config, scenarios and output paths, and `ALIGNFIRST_REPO_DIR`. Export the other variables of `.env.local` too, or pass `--env-file`: the overlay requires some of them. Pre-create the writable bind-mount directories as yourself. Keep the dedicated Codex home outside the build context, mounted read-only.
3. Build the installed package's unchanged `Dockerfile.base` with your UID and GID, then only the `bus` service, whose image every service shares. `BUILDX_BUILDER=default` selects the Docker-driver builder of the default context for one command, without changing the global builder:

   ```sh
   # HARNESS_RUN is the absolute path of the consumer copy.
   package_dir="$HARNESS_RUN/node_modules/@alignfirst/openclaw-test"
   export OPENCLAW_TEST_BASE_TAG="acceptance-$nonce"
   export OPENCLAW_TEST_CONSUMER_IMAGE="openclaw-$nonce:acceptance"
   project="openclaw-$nonce-w1"
   docker build -f "$package_dir/Dockerfile.base" \
     --build-arg ASSISTANT_UID="$(id -u)" --build-arg ASSISTANT_GID="$(id -g)" \
     -t "paleo/openclaw-test-base:$OPENCLAW_TEST_BASE_TAG" "$package_dir"
   BUILDX_BUILDER=default docker compose -f "$HARNESS_RUN/docker-compose.yml" \
     -p "$project" build bus
   ```

4. Render a private runtime config as the runner does: expand the environment, drop a provider whose key or model ID is empty, and set `agents.entries.main.model`. Keep it outside artifacts and build contexts, with mode `0600`. For Terra acceptance, select the Terra model of `.env.local`, use the Haiku judge through OpenRouter, and clear the Anthropic and Z.AI keys. Pass the same environment, config and worker paths to every Compose command.
5. For each cell, refresh a private workspace copy, then run `up -d --no-build --pull never --force-recreate --wait bus gateway`. Run `run --rm --no-deps --pull never --use-aliases runner` with the runner arguments of `packages/openclaw-test/src/loop.ts`. Check both the runner's exit code and its cell result. Recreate the stack between cells.
6. Wait for every runner, then tear down only your project, with the same Compose files and environment. Remove only its own volumes and networks. Keep the timestamped results and the sanitized logs. The expanded Compose configuration can expose secrets: inspect project labels and sanitized errors instead.

Unique tags isolate names, not CPU, memory, disk or build cache. Agree on a resource window, and start with one worker. Never overwrite the shared version tag, prune the daemon or sweep another project. To use the stock CLI instead, take exclusive ownership of its shared base tag through both builds, or use a separate daemon.

## Fixtures

Each scenario starts by running `openclaw-assistant-tests/scripts/reset-fixture.mjs` in the gateway. It materializes three Git repositories from `projects-fixture/template/`: `nimbus` and `lumen` under `/home/assistant/projects`, and `orion` under `/home/assistant/projects/external-projects`. It also creates the empty `external-projects/` and `lifecycle-projects/` directories, whose policy is in the "Projects" section of `workspace/AGENTS.md`. Each project gets its own port block (`openclaw-assistant-tests/scripts/fixture-personalization.ts`).

Before deleting the previous tree, the reset cleans up each project while its workspace recipes still exist: it prunes the orphaned workspaces, stops every dev server, tears down each named workspace, then prunes again. A failed step aborts the reset and keeps the tree and its state for diagnosis.

A24 and A25 then convert `nimbus` into a project without workspace tooling (`openclaw-assistant-tests/scripts/lightweight-fixture.ts`).

A managed worktree of a `webchat` conversation lives in the gateway's state directory, outside the shared fixture volume. A scenario reads it through `ctx.execInGateway`.

## Scenarios

Each file of `scenarios/` is one scenario; its header comment says what it establishes. Shared helpers live in `scenarios/_lib/`. The [package README](../../packages/openclaw-test/README.md#scenarios) gives the format.

| Concern | Scenarios |
| --- | --- |
| Thread handoff and takeover | A01, A15, A18, A20, A21, A23 |
| Project resolution | A02, A04, A05, A10, A11, A14 |
| Questions, status and small talk | A03, A06, A07, A22 |
| Delegation and background coding | A08, A16, A17, A19 |
| The `alignfirst code` contract, without a model | A09 |
| Project creation and removal | A12, A13 |
| Companion plans in a project without workspace tooling | A24, A25 |
| App conversations, on `webchat` only | A26, A27 |

Each scenario uses its own range of ticket IDs (`scenarios/_lib/common-constants.ts`), so a foreign ID in a run is bleed from another scenario. The test sender is `ROBIN01`, listed in `workspace/USER.md`.

### Scenario selection

The project runs no OpenClaw scenario, by the policy of [`ASSISTANTS.md`](../../ASSISTANTS.md#openclaw-regression-policy). This section stays as the reference of the harness: a playbook edit needs no run, a run selects a few representative scenarios, and the full matrix is never the default.

1. Record the selected cases and what each checks. For example, A01 exercises the native handoff, A08 background completion and later-run delivery, A21 starter retry, and A20 takeover races.
2. Start with one iteration on the relevant surface. Use both channel surfaces when the change affects their shared contract.
3. Rebuild the CLIs and the image, then run the selection:

   ```bash
   npm run build --prefix ..
   npm run env:build
   CODING_AGENT=codex npm run e2e -- --channel slack-mock --iterations 1 \
     A01-new-work-to-be-done A08-go-ahead-delegation
   CODING_AGENT=codex npm run e2e -- --channel webchat \
     A26-app-conversation-from-home A27-managed-worktree-conversation
   ```

4. Inspect the cell results, transcripts and gateway logs. Investigate and fix unexpected errors before expanding coverage, then rerun the affected case.
5. Add scenarios, surfaces or iterations only for a recorded coverage gap or diagnostic reason. A failure alone is no reason for a full matrix.

A09 needs no model or channel repetition. Run it once for each coding agent the change affects:

```bash
CODING_AGENT=codex npm run e2e -- --channel slack-mock A09-code-agent-contract
```

Select `claude` or `pi` the same way. Clear `CODING_AGENT_MODELS`, or include the contract model of the selected agent.

## What the tests establish

Record conversation-model results apart from offline checks, which start no Docker, import no credential and run no scenario.

A mocked coding agent establishes neither native permissions, nor Pi authentication, nor project trust. Live deployment needs its own evidence. A native probe of Codex 0.162.1 found that its `workspace-write` sandbox makes the shared project `.plans` and `.local` read-only. A companion directory stays writable through `--add-dir`. Pi runs with ordinary OS access, without sandbox confinement.

## Offline helper checks

`npm test`, and so the CI, runs only the light OpenClaw unit suites. From the repository root, with Node 26, run the other OpenClaw suites:

```sh
npm run build
npm run vendor --prefix openclaw-assistant-tests
npm install --prefix openclaw-assistant-tests
npm run test:openclaw
```

`npm run test:openclaw` chains four steps. Run only the steps a change concerns:

1. `npm run test:openclaw --workspaces --if-present`: the channel mocks, and the `openclaw-test` suites that spawn its built CLI against stand-in Docker binaries.
2. `npm run test:openclaw-integration --workspace @alignfirst/service-openclaw-plugin`: the [deterministic gateway suite](#deterministic-gateway-suite).
3. `npm run test:openclaw-templates`: the deployment templates and the links of the setup skill.
4. `npm test --prefix openclaw-assistant-tests`: the harness helper suite.

For a harness change, also run `npm run typecheck --prefix openclaw-assistant-tests` and `sh -n openclaw-assistant-tests/scripts/gateway-entrypoint.sh`.

The harness helper suite is pure Node. It works in temporary directories, and runs no package install, AlignFirst workspace or scenario. Parser-only stream permutations belong to the adapter tests of `alignfirst`.

## Vendored packages

The harness installs tarballs built from this checkout (`openclaw-assistant-tests/scripts/vendor-packages.mjs`), so it tests the local sources rather than a registry release. `npm run env:build` vendors, installs, then builds the image, so the next build picks up a source edit. Run `npm run vendor` before a standalone `npm install`: the tarballs must exist. For offline checks, these two steps need neither Docker nor credentials.

## Deterministic gateway suite

This suite makes no model call and runs outside Docker, against the OpenClaw executable pinned in the root lockfile. Run `npm run build` from the repository root first. Its preflight checks only that a build exists, so rebuild after a source change. From the repository root:

```sh
KEEP_THREAD_HANDOFF_ARTIFACTS=1 npm run test:openclaw-integration --workspace @alignfirst/service-openclaw-plugin
```

`KEEP_THREAD_HANDOFF_ARTIFACTS=1` keeps the gateway logs, scripted-provider requests, configuration and SQLite state under `/tmp/thread-handoff-*`. Without it, the fixtures are cleaned.

To run the suite against a clean packed install, set `THREAD_HANDOFF_PACKED_ROOT` to the absolute directory of that consumer, provisioned separately. The fixture then uses that install's OpenClaw executable and plugins. It certifies neither official plugin capture, nor credential import, nor Terra.
