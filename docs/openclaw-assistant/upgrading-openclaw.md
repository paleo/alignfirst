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
- Recheck `PluginRuntimeChannel.inbound.dispatchReply` in `src/plugins/runtime/types-channel.ts` and the `AssembledChannelTurn` delivery adapter's `durable` option in `src/channels/turn/types.ts` and `durable-delivery.ts`, including `to`, `threadId`, and `replyToId` resolution. Also recheck `reply.finalizeInboundContext`, `session.recordInboundSession`, the gateway `wake` method used by `openclaw system event --mode now`, and the native exec-completion turn (`src/agents/bash-tools.exec-notify.ts`).
- Recheck `resolveMessageToolSourceReplyFinal` in `src/agents/embedded-agent-message-tool-source-reply.ts`. The deterministic control “ends a Slack channel turn on a starter sent without an explicit finality” must end on that post with no handoff. The explicit `final: false` starters must continue to `thread_handoff start`.
- Recheck `HEARTBEAT_OK` and `NO_REPLY` on native completion and plugin-dispatched reply runs, the isolated-finalizer control, and `silentReply` defaults in `src/shared/silent-reply-policy.ts`. Use the deterministic gateway suite: a default change can escape both the changelog and config help.
- Recheck `transcript_events` in `src/state/openclaw-agent-schema.sql` against the harness readers (`packages/openclaw-test/src/transcript-store.ts`, `openclaw-assistant-tests/scripts/inspect-thread.ts`). On 2026.12.12 live transcript events use inline JSON or Zstd; cold-archive rows may lack both. Also check `trajectory_runtime_events`: its Brotli codec stores `event_payload` with `event_codec` and leaves `event_json` empty. The native-completion probe reads that table.
- Recheck the file-log path and artifact archive. Since 2026.12.12 the default follows the state directory; the harness selects a container-local file that the runner archives before stack recreation.
- Recheck the credential import and version-specific build repair described in [Running the OpenClaw Tests](./running-openclaw-tests.md#configuration). Remove a workaround only after the subscription-backed Terra scenario passes without it.

## Bump the harness pins

- [`openclaw-assistant-tests/package.json`](../../openclaw-assistant-tests/package.json) — the exact `"openclaw"` pin.
- [`openclaw-assistant-tests/Dockerfile`](../../openclaw-assistant-tests/Dockerfile) — the three `npm:@openclaw/<plugin>@<version>` installs.
- `packages/openclaw-{test,channel-mock-core,discord-mock,slack-mock}/package.json` and `packages/service-openclaw-plugin/package.json` — the exact dev dependencies. Set them to the new version, then run `npm install` at the root: the root `package-lock.json` holds the executable the deterministic suite runs. An exact version keeps npm off the `extended-stable` line.
- [`scripts/cli-runtimes.mjs`](../../scripts/cli-runtimes.mjs) — the OpenClaw installed by the CLI runtime acceptance.
- [`openclaw-assistant-tests/openclaw.json`](../../openclaw-assistant-tests/openclaw.json) — the OpenAI model row under `models.providers.openai.models`. It declares the Terra model whose ID comes from `OPENCLAW_TEST_OPENAI_MODEL`. OpenClaw 2026.12.12 includes Terra in its catalog; the harness keeps the explicit row with matching input, output, context and reasoning fields. Recheck those fields against the new catalog.
- The `peerDependencies` ranges of `service-openclaw-plugin` and the three channel mock packages cap the month. Read the manifests and move the cap when the release starts a new month. The mock ranges must also exclude hosts with a different Zod pin. A peer range change needs a changeset.

The official plugins require the OpenClaw version they ship with, so the Dockerfile installs and the `openclaw` pin move together.

Match mock-core's exact Zod development and peer pins to the host, even when standalone latest is newer; see its [compatibility contract](../../packages/openclaw-channel-mock-core/README.md). Test the public plugin config schema and inspect `npm ls zod typebox --all` without overriding host-owned copies. On 2026.12.12, mock-core and OpenClaw resolve a single Zod `4.6.7`; the packed-boundary harness check passed.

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

Both unstarted 2026.12.12 scratch workspaces returned `ok: false` with just `core/doctor/browser`: legacy Browser Relay Authentication is enabled. Neither reported node-hosting or heartbeat migration findings. Investigate any additional finding. A zero process exit does not establish `ok: true`.

## Inspect a running gateway

`env:up` starts the worker gateways with the harness config. Ask one which jobs and plugins the release materialized on its own:

```sh
npm run env:up
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw automations list --all --json
docker exec openclaw-assistant-tests-w1-gateway-1 openclaw plugins list --json
docker logs openclaw-assistant-tests-w1-gateway-1 2>&1 | grep 'failed during load'
```

Poll the automation list to convergence with a bounded deadline. On the running 2026.12.12 harness it stabilized at `[]`. The enabled plugin list matched `plugins.allow`: `alignfirst-service`, `browser`, `codex`, `discord-mock` and `slack-mock`. The unfiltered inventory also includes disabled bundled plugins, including `skill-workshop` (`enabled: false`). A new enabled job or plugin needs investigation. The load-error check must print nothing: gateway health alone does not establish that a plugin loaded. For the Codex image constraint, see [Running the OpenClaw Tests](./running-openclaw-tests.md#configuration).

Fresh deployment seed replays on 2026.12.12 created one disabled `Proactive check (main)`. Doctor migrated a previously enabled heartbeat to an enabled automation. On an existing deployment, follow the [suppressed gateway start](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/operations/update-assistant.md#gateway-unit-and-suppressed-start) and verify zero enabled jobs before restarting normally.

The deterministic gateway suite emitted no mock SDK deprecations. The Docker acceptance log did record an SDK warning for `loadAuthProfileStoreWithoutExternalProfiles` during Codex credential import. The call is in OpenClaw's own `extensions/codex/src/migration/auth.ts`, not in an AlignFirst mock. Recheck the upstream importer before its synchronous SDK API is removed.

## Run the regression scenarios

Select a few representative scenarios for the release's changed behavior using [Scenario selection](./running-openclaw-tests.md#scenario-selection). Never run the full matrix by default. Use only Terra for conversation-model tests and Haiku through OpenRouter for the judge. Start with one iteration on the relevant surface; include both surfaces when the change affects their shared contract.

A change to plugin loading or to tool and hook registrations hits the handoff (A01). A change to reply delivery hits starter retry (A21) and later-run delivery (A08). A change to session events or turn queuing hits the background completion chain (A08 on Slack and A26 on WebChat) and takeover race (A20). Choose the relevant cases rather than collecting every example into an upgrade checklist.

Inspect retained artifacts for unexpected errors, identify their cause and fix them before expanding coverage. Rerun the affected case to verify the fix. Record the reason for any additional scenarios, surfaces or iterations; a full matrix requires explicit justification.

```sh
npm run env:down
```

## Propagate to the deployment template

The deployment guide installs the latest stable release without deployment version pins. Derive launcher prerequisites from installed metadata. When the release retires a config key the seed sets, delete or replace the line. When it retires a workspace file or changes operator-visible behavior, update the deployment template of the `alignfirst-openclaw-setup` skill: it describes a fresh install on the current release, so retired files and keys leave it, and the consumers' own runbooks carry the migration. When it turns on a background behavior or hides a tool the playbook calls, add the opt-out to `base/infra/openclaw/seed/common.sh` and to `openclaw-assistant-tests/openclaw.json`, which carry the same opt-outs. Bump the `version` in the skill's `SKILL.md`.

Every other changed default stays out of the seed. The rendered repository states the rule in [`docs/configuration.md`](../../skills/alignfirst-openclaw-setup/assets/openclaw-assistant-template/base/docs/configuration.md): a pin needs a stated policy, and preserving previous behavior is not one. The opt-outs above hold their policies: no autonomous model spend, no telemetry ping, and a handoff and reply contract visible on every turn.

## Known audit exceptions

OpenClaw `2026.12.12` ships npm `12.2.1`. Of the previously approved exceptions under `node_modules/npm/node_modules/<package>`, `ip-address@10.7.2` and `undici@6.29.0` still have findings. Bundled `glob@13.0.6`, `minimatch@10.2.5` and `tar@7.5.22` also have findings; `tar` and `undici` are high severity. Outside the bundle, the audit reports OpenClaw's `minimatch@10.2.6` in both trees and Pi's `minimatch@11.0.9` at the root. These other findings are unresolved, not additional approved exceptions. The old findings for brace-expansion, postcss-selector-parser, host Zod, host Undici and unbundled Glob are gone. Unbundled `brace-expansion` resolves to `5.0.12`.

The 2026-12-15 audits returned 17 findings at the root and 21 in the standalone harness. `--omit=dev` returned zero at the root and the same 21 in the harness, where the OpenClaw dependency is production. Record exact advisory paths with each upgrade. Ordinary transitive updates cannot repair bundled files; leave the files intact and keep the findings visible.
