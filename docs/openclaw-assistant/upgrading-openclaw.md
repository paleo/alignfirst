---
title: Upgrading OpenClaw
summary: Procedure for moving the harness, the docs and the deployment template to a new OpenClaw release.
read_when:
  - upgrading OpenClaw to a new release
  - checking an OpenClaw release for changes that affect AlignFirst
---

# Upgrading OpenClaw

## Pick the release

Target the release under the npm `latest` tag. Skip `beta` and `extended-stable`:

```sh
npm view openclaw dist-tags
```

The harness version is the exact `"openclaw"` pin in [`openclaw-assistant-tests/package.json`](../../openclaw-assistant-tests/package.json).

## Refresh the read-only clone

`.local/openclaw/` is a shallow clone of the upstream repository, kept to verify the source claims of [OpenClaw Context Engineering](./openclaw-context-engineering.md). When `.local` is shared across worktrees, review the upgrade in a private scratch clone: never switch the shared clone during another task. Move a clone you own to the new tag:

```sh
git -C .local/openclaw fetch --quiet --depth=1 origin tag v<version>
git -C .local/openclaw switch --quiet --detach v<version>
```

Keep `--quiet` on both commands: errors still print, and the fetch of this large repository would otherwise flood the transcript with progress output. Tags fetched earlier stay available, so two-tag diffs work.

If the clone is missing:

```sh
git clone --quiet --depth=1 --branch v<version> https://github.com/openclaw/openclaw.git .local/openclaw
```

## Review the upstream changes

- Search the release's changelog, `CHANGELOG/<version>.md` in the clone, for `by default` too. A channel default such as `allowBots` can appear there without a change of the config help.
- Diff the surfaces our documentation describes: `git -C .local/openclaw diff v<old> v<new> --stat -- src/agents src/commands`, then the files behind any suspicious line.
- Re-verify the claims of [OpenClaw Context Engineering](./openclaw-context-engineering.md) and [OpenClaw Webchat Surface](./openclaw-webchat.md) against the new tag. Doctor does not flag a silent behavior shift, such as a narrowed subagent bootstrap.
- Compare the workspace files of the deployment template (`skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/infra/openclaw/workspace/`) with `WORKSPACE_BOOTSTRAP_FILENAMES` in `src/agents/workspace-bootstrap-policy.ts`. Remove a retired file from the template and from its `chattr` lists.
- Diff the config help: `git -C .local/openclaw diff v<old> v<new> -- 'src/config/schema.help.*.ts'`. Look for defaults that enable background work, telemetry or hidden tool schemas, which the changelog and Doctor can miss. See [Propagate](#propagate-to-the-deployment-template).
- Recheck the public plugin tool and hook context, the routing helpers, the state-root resolver and the session-binding APIs that `@alignfirst/service-openclaw-plugin` uses. Load the plugin from an ordinary external path: an allowlist grants no official-plugin trust.
- Recheck which plugin registration supplies a turn's tool factories and which runs its tool hooks (`src/agents/runtime-plugins.ts`). The plugin shares its state across them (`packages/service-openclaw-plugin/src/thread-handoff/process-shared.ts`), and a test with a single registration misses the split.
- Check `PluginRuntimeChannel.inbound.dispatchReply` in `src/plugins/runtime/types-channel.ts`, `reply.finalizeInboundContext` and `session.recordInboundSession`.
- Check how the `AssembledChannelTurn` adapter resolves `to`, `threadId` and `replyToId` for `durable` delivery, in `src/channels/turn/types.ts` and `durable-delivery.ts`.
- Check both completion paths: the gateway `wake` method behind `openclaw system event --mode now`, and the native exec notice of `src/agents/bash-tools.exec-notify.ts`.
- Check `resolveMessageToolSourceReplyFinal` in `src/agents/embedded-agent-message-tool-source-reply.ts`. The Slack control must stop after the starter when `final` is omitted, and a starter with `final: false` must reach `thread_handoff start`.
- Review the `silentReply` defaults in `src/shared/silent-reply-policy.ts`.
- Compare `transcript_events` in `src/state/openclaw-agent-schema.sql` with `packages/openclaw-test/src/transcript-store.ts` and `openclaw-assistant-tests/scripts/inspect-thread.ts`. On 2026.12.12, live events use inline JSON or Zstd, and cold-archive rows may lack both.
- Compare `trajectory_runtime_events` with `packages/service-openclaw-plugin/test/integration/trajectory.ts`. A Brotli row stores its payload in `event_payload` and leaves `event_json` empty.
- Verify that the runner still archives `gateway.log` before it recreates the stack (`packages/openclaw-test/src/gateway-log.ts`).
- Recheck the harness workarounds: the credential import of `openclaw-assistant-tests/scripts/gateway-entrypoint.sh`, and the repair steps that the comments of the harness `Dockerfile` explain. Remove a workaround only after the subscription-backed Terra scenario passes without it.

## Bump the harness pins

- [`openclaw-assistant-tests/package.json`](../../openclaw-assistant-tests/package.json) — the exact `"openclaw"` pin.
- [`openclaw-assistant-tests/Dockerfile`](../../openclaw-assistant-tests/Dockerfile) — the three `npm:@openclaw/<plugin>@<version>` installs.
- `packages/openclaw-{test,channel-mock-core,discord-mock,slack-mock}/package.json` and `packages/service-openclaw-plugin/package.json` — the exact dev dependencies. Set them to the new version, then run `npm install` at the root: the root `package-lock.json` holds the executable that the deterministic suite runs. An exact version keeps npm off the `extended-stable` line.
- The root `package.json` and `openclaw-assistant-tests/package.json` — the `openclaw@<version>` entry of `allowScripts`. Review the install scripts of the new version first ([Install and run](./running-openclaw-tests.md#install-and-run)).
- [`scripts/cli-runtimes.mjs`](../../scripts/cli-runtimes.mjs) — the OpenClaw that the CLI runtime acceptance installs.
- [`openclaw-assistant-tests/openclaw.json`](../../openclaw-assistant-tests/openclaw.json) — match Terra's input, output, context and reasoning fields under `models.providers.openai.models` to the new catalog. Keep the ID configurable through `OPENCLAW_TEST_OPENAI_MODEL`.
- `service-openclaw-plugin` and the three channel mock packages — extend the upper bound of `peerDependencies.openclaw` for a new release month. Limit mock support to the hosts with the same Zod pin. Add a changeset for each changed range.

The official plugins require the OpenClaw version they ship with, so the Dockerfile installs and the `openclaw` pin move together.

Match the Zod development and peer pins of mock-core to the host. Test the public plugin config schema from packed packages. `npm ls zod typebox --all` verifies that the mocks and OpenClaw [share one Zod instance](../../packages/openclaw-channel-mock-core/README.md).

Then rebuild the harness image with `npm run env:build` in `openclaw-assistant-tests/`, when its shared base tag is yours alone. On a shared Docker daemon, follow [Shared-daemon isolation](./running-openclaw-tests.md#shared-daemon-isolation) instead, and keep its private image, Compose project and environment for the rest of this procedure. Doctor then runs on `"$OPENCLAW_TEST_CONSUMER_IMAGE"`, and the gateway starts with the raw Compose `up` of its step 5 and answers as `"$project-gateway-1"`. Never run `env:up` or `env:down` on that route: `env:down` stops every worker project named after the consumer directory, other users' projects included.

Before any model-driven scenario, run the [deterministic gateway suite](./running-openclaw-tests.md#deterministic-gateway-suite) against the new host. A plugin that imports proves none of the handoff contracts that the suite combines.

## Run doctor in a throwaway container

Doctor is the upstream migration detector: it flags retired workspace files, retired config keys and pending state migrations. Run it against scratch copies of the two workspaces we ship, the harness reference and the deployment template (the base files plus one surface's `AGENTS.md`). Never run it on the originals: `--fix` rewrites files.

```sh
cd openclaw-assistant-tests
template=../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template
cp -r workspace /tmp/doctor-harness
cp -r $template/base/infra/openclaw/workspace /tmp/doctor-template
cp $template/variants/surfaces/slack/infra/openclaw/workspace/AGENTS.md /tmp/doctor-template/
for ws in /tmp/doctor-harness /tmp/doctor-template; do
  docker run --rm -v $ws:/home/assistant/.openclaw/workspace \
    -e ANTHROPIC_API_KEY=x -e OPENROUTER_API_KEY=x -e ZAI_API_KEY=x \
    --entrypoint /usr/local/bin/openclaw \
    openclaw-assistant-tests-openclaw-test:latest doctor --json
done
```

Read `ok` in the JSON, even when Doctor exits successfully. On 2026.12.12, before any gateway start, both workspaces returned `ok: false` with one finding: `core/doctor/browser` reported the legacy Browser Relay Authentication. Investigate any other finding.

## Inspect a running gateway

`env:up` starts the worker gateways with the harness config. Ask one which jobs and plugins the release materialized on its own:

```sh
npm run env:up
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw automations list --all --json
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw plugins list --json
docker logs openclaw-assistant-tests-w1-gateway-1 2>&1 | grep 'failed during'
```

Poll the automation list until it stabilizes or the check times out. Compare the results with the 2026.12.12 harness, and investigate any change:

- The automation list was empty.
- The enabled plugins matched `plugins.allow` of `openclaw.json`. The inventory listed `skill-workshop` as disabled.
- The load-error check printed nothing. A healthy gateway can still have plugin failures.

A fresh 2026.12.12 deployment has one disabled `Proactive check (main)`, and Doctor keeps the enabled state of a migrated heartbeat. On an existing deployment, [start with scheduling suppressed](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/operations/update-assistant.md#gateway-unit-and-suppressed-start), and verify that every job is disabled before a normal restart.

On 2026.12.12, the deterministic suite reported no deprecated call of the mock SDK. In Docker, OpenClaw's Codex importer called the deprecated `loadAuthProfileStoreWithoutExternalProfiles`: recheck `extensions/codex/src/migration/auth.ts` before the SDK removes that API.

## Run the regression scenarios

No scenario is run, by the policy of [`ASSISTANTS.md`](../../ASSISTANTS.md#openclaw-regression-policy). The selection below stays as reference. A run selects a few representative scenarios for the release's changed behavior, as [Scenario selection](./running-openclaw-tests.md#scenario-selection) describes. Pick them by the behavior at risk:

- Plugin loading, or tool and hook registration: the handoff (A01).
- Reply delivery: the starter retry (A21) or later reports (A08).
- Session events or turn queuing: background completion (A08 on Slack, A26 on webchat) or the takeover race (A20).

Then stop the stack. On a shared daemon, tear down only your project instead, as step 6 of the isolation procedure does.

```sh
npm run env:down
```

## Propagate to the deployment template

The deployment guide installs the latest stable release, without version pins, and derives the launcher prerequisites from the installed metadata. The deployment template of the `alignfirst-openclaw-setup` skill describes a fresh install on the current release: retired files and keys leave it, and the consumers' own runbooks carry the migration.

- When the release retires a config key that the seed sets, delete or replace the line.
- When it retires a workspace file or changes a behavior that operators see, update the template.
- When it turns on a background behavior or hides a tool that the playbook calls, add the opt-out to `base/infra/openclaw/seed/common.sh` and to `openclaw-assistant-tests/openclaw.json`, which carry the same opt-outs.
- Bump `metadata.version` in the skill's `SKILL.md`.

Every other changed default stays out of the seed. The [configuration document](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/configuration.md) of the rendered repository states the rule: a pin needs a stated policy, and preserving the previous behavior is none. The opt-outs above hold their policies: no autonomous model spend, no telemetry ping, and a handoff and reply contract visible on every turn.

## Known audit exceptions

OpenClaw 2026.12.12 bundles npm 12.2.1. Only two approved exceptions still have findings under `node_modules/npm/node_modules/`: `ip-address@10.7.2` and `undici@6.29.0` (high severity).

Unresolved findings without an approved exception:

- Bundled with npm: `glob@13.0.6`, `minimatch@10.2.5` and `tar@7.5.22` (high severity).
- Outside the bundle: OpenClaw's `minimatch@10.2.6` in both trees, and Pi's `minimatch@11.0.9` at the root.

On 2026-12-15, the root audit reported 17 findings, and none with `--omit=dev`. The standalone harness reported 21 in both modes, since OpenClaw is a production dependency there.

Record the advisory paths at each upgrade. Leave the bundled files intact, and report their findings until upstream fixes them.
