---
title: Upgrading OpenClaw
summary: Procedure for moving the test harness, the docs and the deployment template to a new OpenClaw release.
read_when:
  - upgrading OpenClaw to a new release
  - refreshing the read-only clone in .local/openclaw
  - checking an OpenClaw release for behavior changes that affect AlignFirst
---

# Upgrading OpenClaw

## Pick the release

Target the release under the npm `latest` tag; skip `beta` and `extended-stable`:

```sh
npm view openclaw dist-tags
```

The harness version is the exact `"openclaw"` pin in [`openclaw-assistant-tests/package.json`](../../openclaw-assistant-tests/package.json).

## Refresh the read-only clone

`.local/openclaw/` is a shallow clone of the upstream repository, kept for verifying source claims ([openclaw-context-engineering.md](./openclaw-context-engineering.md)). If `.local` is shared across worktrees, use a private scratch clone for the upgrade review; do not switch the shared clone during another task. For an exclusively owned clone, move it to the new tag:

```sh
git -C .local/openclaw fetch --quiet --depth=1 origin tag v<version>
git -C .local/openclaw switch --quiet --detach v<version>
```

Keep `--quiet` on both commands: errors still print, and without it the fetch of this large repository floods the transcript with progress output. Tags fetched earlier stay available, so two-tag diffs work.

If the clone is missing:

```sh
git clone --quiet --depth=1 --branch v<version> https://github.com/openclaw/openclaw.git .local/openclaw
```

## Review the upstream changes

- Search the new release's changelog, `CHANGELOG/<version>.md` in the clone, including `by default`. Channel defaults such as `allowBots` can appear there without a config-help change.
- Diff the surfaces our documentation describes: `git -C .local/openclaw diff v<old> v<new> --stat -- src/agents src/commands`, then the files behind any suspicious stat line.
- Re-verify the claims of [openclaw-context-engineering.md](./openclaw-context-engineering.md) against the new tag; the document names its source files and verification baselines. Doctor does not flag silent behavior shifts such as a narrowed subagent bootstrap.
- Compare the deployment template's workspace files (`skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/infra/openclaw/workspace/`) with `WORKSPACE_BOOTSTRAP_FILENAMES` in `src/agents/workspace-bootstrap-policy.ts`. Remove retired files from the template and its `chattr` lists.
- Diff the config help between the tags: `git -C .local/openclaw diff v<old> v<new> -- 'src/config/schema.help.*.ts'`. Look for defaults that enable background work, telemetry or hidden tool schemas; see [Propagate](#propagate-to-the-deployment-template). The changelog and doctor can miss these changes.
- Recheck the public plugin tool/hook context, routing helpers, state-root resolver, and session-binding APIs required by `@alignfirst/service-openclaw-plugin`. Load it from an ordinary external path; an allowlist is not an official-plugin trust grant.
- Recheck which plugin registration supplies a turn's tool factories and which runs its tool hooks (`src/agents/runtime-plugins.ts`). Cover the split documented in [the plugin's state-sharing contract](./openclaw-plugin.md#what-the-plugin-does); a single-registration test missed it.
- Check `PluginRuntimeChannel.inbound.dispatchReply` in `src/plugins/runtime/types-channel.ts`, `reply.finalizeInboundContext` and `session.recordInboundSession`.
- Check how the `AssembledChannelTurn` adapter resolves `to`, `threadId` and `replyToId` for `durable` delivery in `src/channels/turn/types.ts` and `durable-delivery.ts`.
- Check both completion paths: the gateway `wake` method used by `openclaw system event --mode now` and the native exec notice in `src/agents/bash-tools.exec-notify.ts`.
- Check `resolveMessageToolSourceReplyFinal` in `src/agents/embedded-agent-message-tool-source-reply.ts`. The Slack control should stop after the starter when `final` is omitted. Starters with `final: false` should reach `thread_handoff start`.
- Review `silentReply` defaults in `src/shared/silent-reply-policy.ts`. Use the deterministic suite to check both silent tokens on Slack exec completion, `HEARTBEAT_OK` on takeover and the Discord finalizer control.
- Compare `transcript_events` in `src/state/openclaw-agent-schema.sql` with `packages/openclaw-test/src/transcript-store.ts` and `openclaw-assistant-tests/scripts/inspect-thread.ts`. On 2026.12.12, live events use inline JSON or Zstd. Cold-archive rows may lack both.
- Compare `trajectory_runtime_events` with `packages/service-openclaw-plugin/test/integration/trajectory.ts`. Brotli rows store the payload in `event_payload` and leave `event_json` empty.
- Verify that the runner archives `gateway.log` before recreating the stack. On 2026.12.12, the default log directory moved under the state directory.
- Recheck the credential import and version-specific build repair described in [Running the OpenClaw Tests](./running-openclaw-tests.md#configuration). Remove a workaround only after the subscription-backed Terra scenario passes without it.

## Bump the harness pins

- [`openclaw-assistant-tests/package.json`](../../openclaw-assistant-tests/package.json) — the exact `"openclaw"` pin.
- [`openclaw-assistant-tests/Dockerfile`](../../openclaw-assistant-tests/Dockerfile) — the three `npm:@openclaw/<plugin>@<version>` installs.
- `packages/openclaw-{test,channel-mock-core,discord-mock,slack-mock}/package.json` and `packages/service-openclaw-plugin/package.json` — the exact dev dependencies. Set them to the new version, then run `npm install` at the root: the root `package-lock.json` holds the executable the deterministic suite runs. An exact version keeps npm off the `extended-stable` line.
- [`scripts/cli-runtimes.mjs`](../../scripts/cli-runtimes.mjs) — the OpenClaw installed by the CLI runtime acceptance.
- [`openclaw-assistant-tests/openclaw.json`](../../openclaw-assistant-tests/openclaw.json) — match Terra's input, output, context and reasoning fields under `models.providers.openai.models` to the new catalog. Keep the ID configurable through `OPENCLAW_TEST_OPENAI_MODEL`.
- `service-openclaw-plugin` and the three channel mock packages — extend the `peerDependencies.openclaw` upper bound for a new release month. Limit mock support to hosts with the same Zod pin. Add a changeset for each changed range.

The official plugins require the OpenClaw version they ship with, so the Dockerfile installs and the `openclaw` pin move together.

Match mock-core's Zod development and peer pins to the host. Test the public plugin config schema from packed packages. Use `npm ls zod typebox --all` to verify that the mocks and OpenClaw [share one Zod instance](../../packages/openclaw-channel-mock-core/README.md) (`4.6.7` on 2026.12.12).

Then rebuild the harness image: `npm run env:build` in `openclaw-assistant-tests/` when its shared base tag is exclusively owned. On a shared Docker daemon, the [manual isolation procedure](./running-openclaw-tests.md#shared-daemon-isolation) builds the unchanged base Dockerfile under a nonce-qualified tag and the consumer under a unique image tag. Use raw Compose with an explicit unique `-p` and per-command Docker-driver builder selection. The stock CLI overwrites the base-tag override, so do not use its build/up/run commands for this route. Carry the private absolute path/config overrides through doctor, inspection and each recreated acceptance cell, then tear down only that project.

Before model-driven scenarios, run the harness's deterministic handoff checks against the new host:
confirmed native receipt, trusted tool context, exact canonical thread delivery, reply-run session
start, native background exec completion and its trusted tool-factory context, pending restart recovery, and the human-message-before-takeover race. A successful plugin import alone
does not establish these combined contracts.

Keep the first-attempt assertion on the immediate reply dispatch. It must start and claim the target session before recovery spacing elapses. This catches dispatches that inherit a closed asynchronous work scope from the calling tool turn.

## Run doctor in a throwaway container

Doctor is the upstream migration detector: it flags retired workspace files, retired config keys and pending state migrations. Run it against scratch copies of both workspaces we ship, the harness reference and the deployment template (base files plus one surface's `AGENTS.md`) — never the originals, `--fix` rewrites files:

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

Read `ok` in the JSON even if Doctor exits successfully. Before gateway startup, both 2026.12.12 workspaces returned `ok: false` with one finding: `core/doctor/browser` reported legacy Browser Relay Authentication. Investigate any other finding.

## Inspect a running gateway

`env:up` starts the worker gateways with the harness config. Ask one which jobs and plugins the release materialized on its own:

```sh
npm run env:up
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw automations list --all --json
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw plugins list --json
docker logs openclaw-assistant-tests-w1-gateway-1 2>&1 | grep 'failed during load'
```

Poll the automation list until it stabilizes or the check times out. Compare the results with the 2026.12.12 harness:

- The automation list was empty.
- The enabled plugins matched `plugins.allow`: `alignfirst-service`, `browser`, `codex`, `discord-mock` and `slack-mock`. The inventory listed `skill-workshop` as disabled.
- The load-error check printed nothing. A healthy gateway can still have plugin failures.

Investigate any change. See [Running the OpenClaw Tests](./running-openclaw-tests.md#configuration) for the Codex image requirements.

A fresh 2026.12.12 deployment has one disabled `Proactive check (main)`. Doctor preserves the enabled state of a migrated heartbeat. On existing deployments, [start with scheduling suppressed](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/operations/update-assistant.md#gateway-unit-and-suppressed-start) and verify that all jobs are disabled before restarting normally.

The deterministic suite reported no deprecated mock SDK calls. In Docker, OpenClaw's Codex importer called the deprecated `loadAuthProfileStoreWithoutExternalProfiles`. Recheck `extensions/codex/src/migration/auth.ts` before the SDK removes that API.

## Run the regression scenarios

No scenario is run, by the policy of [`ASSISTANTS.md`](../../ASSISTANTS.md#openclaw-regression-policy); the selection below stays as reference.

Select a few representative scenarios for the release's changed behavior using [Scenario selection](./running-openclaw-tests.md#scenario-selection). Never run the full matrix by default. Use only Terra for conversation-model tests and Haiku through OpenRouter for the judge. Start with one iteration on the relevant surface; include both surfaces when the change affects their shared contract.

Select cases by the behavior at risk:

- Plugin loading or tool and hook registration: handoff (A01).
- Reply delivery: starter retry (A21) or later reports (A08).
- Session events or turn queuing: background completion (A08 Slack or A26 WebChat) or the takeover race (A20).

Inspect retained artifacts for unexpected errors, identify their cause and fix them before expanding coverage. Rerun the affected case to verify the fix. Record the reason for any additional scenarios, surfaces or iterations; a full matrix requires explicit justification.

```sh
npm run env:down
```

## Propagate to the deployment template

The deployment guide installs the latest stable release without deployment version pins. Derive launcher prerequisites from installed metadata. When the release retires a config key the seed sets, delete or replace the line. When it retires a workspace file or changes operator-visible behavior, update the deployment template of the `alignfirst-openclaw-setup` skill: it describes a fresh install on the current release, so retired files and keys leave it, and the consumers' own runbooks carry the migration. When it turns on a background behavior or hides a tool the playbook calls, add the opt-out to `base/infra/openclaw/seed/common.sh` and to `openclaw-assistant-tests/openclaw.json`, which carry the same opt-outs. Bump the `version` in the skill's `SKILL.md`.

Every other changed default stays out of the seed. The rendered repository states the rule in [`docs/configuration.md`](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/configuration.md): a pin needs a stated policy, and preserving previous behavior is not one. The opt-outs above hold their policies: no autonomous model spend, no telemetry ping, and a handoff and reply contract visible on every turn.

## Known audit exceptions

OpenClaw `2026.12.12` bundles npm `12.2.1`. Only two approved exceptions still have findings under `node_modules/npm/node_modules/`: `ip-address@10.7.2` and `undici@6.29.0` (high severity).

Unresolved findings without approved exceptions:

- Bundled with npm: `glob@13.0.6`, `minimatch@10.2.5` and `tar@7.5.22` (high severity).
- Outside the bundle: OpenClaw's `minimatch@10.2.6` in both trees and Pi's `minimatch@11.0.9` at the root.

On 2026-12-15, the root audit reported 17 findings and none with `--omit=dev`. The standalone harness reported 21 in both modes because OpenClaw is a production dependency there.

Record the advisory paths at each upgrade. Leave bundled files intact and report their findings until upstream fixes them.
