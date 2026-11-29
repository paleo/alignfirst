---
title: OpenClaw Test Harness Architecture
summary: How the generic `@alignfirst/openclaw-*` harness packages and consumer plugins fit together — bus, gateway, runner, channel plugins, mocked CLIs, and artifact layout.
read_when:
  - onboarding to the test-runner codebase
  - debugging a scenario that misbehaves at the harness layer
  - touching the Compose stack, the Dockerfile pair, or the mocked-CLI shim
  - extending a channel plugin or adding a new one
---

# OpenClaw Test Harness Architecture

Four generic packages drive automated regression tests against an OpenClaw workspace. Only
`openclaw-test` is the entry point. The AlignDev consumer additionally loads the
`@alignfirst/service-openclaw-plugin` gateway plugin; it is not imposed on generic harness consumers.

| Package                                  | Role                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@alignfirst/openclaw-test`              | Bus, scenario driver, judge, Compose stack, two-Dockerfile pair, CLI (`init` / `env` / `run`).                                                                                        |
| `@alignfirst/openclaw-channel-mock-core` | Shared channel library — bus client, action handlers, plugin/setup factories, account helpers. Not consumed directly.                                                                 |
| `@alignfirst/openclaw-discord-mock`      | Thin wrapper. Registers as channel `discord-mock`, `surface: "discord"`, `autoThread: false`.                                                                                         |
| `@alignfirst/openclaw-slack-mock`        | Thin wrapper. Registers as channel `slack-mock`, `surface: "slack"`, `autoThread: true`.                                                                                              |
| `@alignfirst/service-openclaw-plugin`    | An assistant's OpenClaw capabilities, registered as `alignfirst-service`. Thread handoff converts confirmed native starter delivery into a reply run on the canonical thread session. |

The two wrappers exist side-by-side in one gateway and share a single bus. The runner picks which channel(s) to drive per scenario; `accountId = channelId` keeps per-channel bus state segregated.

## Host runtime and build boundary

The host CLI resolves launcher and runtime once through `@alignfirst/docmap/invocation`, then threads structured commands into init, usage and env/run recovery. Published bins keep Node shebangs. Ordinary `bunx` honors them when Node is installed and runs the CLI with Bun when Node is absent; `bunx --bun @alignfirst/openclaw-test` selects Bun explicitly. Direct Bun entries and Bun-owned scripts preserve Bun, including generated `bun --bun run` follow-ups. No runtime auto-reexecution occurs.

Bun 1.4.4 is the tested host baseline. Host dispatch stays lightweight; the container-only `bus` and `runner` commands load the installed OpenClaw dependency graph on demand. Launcher metadata compatibility alone is insufficient. Bun 1.3.3 lacks APIs used by that graph and by SQLite helpers. This support does not certify Docker, the OpenClaw gateway or native coding agents under Bun.

Bun init writes new scripts that explicitly invoke the installed local entry through Bun, preserving existing scripts. It prints a caller-owned, UID/GID-matched Docker Node/npm preparation command to produce the consumer's npm lockfile before image builds. The generated Dockerfile still requires `package-lock.json` and `npm ci`; a Bun lockfile alone is insufficient. Containers retain Node 26, npm and Node-based scenario loading. Repository builds and standalone vendoring also remain npm operations.

Host Docker supervision waits for process close, drains captured output, forwards handled signals to owned Unix process groups and escalates after a grace period. A rejected matrix worker stops dispatch and joins siblings before rejection. Owned stacks are torn down in `finally`; external/unowned stacks remain outside that ownership. Runtime configs follow container mount lifetime, including retained warm workers and stopped containers.

## Service topology

Three Compose services. All three are built from the **same image** — only the `command` differs.

```
            ┌─────────┐
inbound ──▶ │   bus   │ ◀── outbound (every channel plugin)
            └────┬────┘
                 │ HTTP :43123
       ┌─────────┴─────────┐
       │                   │
   ┌───▼───┐           ┌───▼────┐
   │gateway│           │ runner │
   └───┬───┘           └───┬────┘
       │ exec()            │ POST :43124 /mock-cli/invoke
       ▼                   ▲
   /opt/openclaw-test/mocks/bin ──────┘   (gateway-side claude/codex/pi/gh shims)
```

- **`bus`** — in-memory state store. Conversations, threads, messages, events, cursors. Exposes a small HTTP API consumed by `bus-client.ts` in `channel-mock-core`.
- **`gateway`** — runs OpenClaw and loads both channel plugins via `plugins.load.paths`. Talks to the bus through its channel plugins; talks to the runner through the mocked-CLI shim. The AlignDev overlay imports mounted Codex credentials, when present, into the `main` agent's auth store before starting the gateway.
- **`runner`** — runs scenarios serially. Mints a fresh `conversationId` per task, pushes inbounds onto the bus, polls outbounds, asserts, runs the judge, writes artifacts.

Healthchecks gate `gateway` on `bus`, and the one-shot `runner` invocation on `gateway`. `runner` is started with `docker compose run --rm --use-aliases runner`; without `--use-aliases` the one-shot container has no network alias and the gateway-side shim's `POST http://runner:43124` fails with `getaddrinfo EAI_AGAIN runner`.

## Two-Dockerfile pattern

`openclaw-test` ships `Dockerfile.base` (consumer-agnostic): Node 26 Alpine, `assistant` user with host-matched UID/GID, the mock-CLI **shim binary** at `/opt/openclaw-test/mocks/bin/mock-cli-shim` (no per-command symlinks — consumers add their own), `/etc/profile` rewritten to keep `/opt/openclaw-test/mocks/bin` first in PATH, and the exec watcher binary at `/usr/local/bin/exec-watcher`. Anything else the fixture needs at runtime (`git`, `pnpm` via Corepack, reset scripts, per-command shim symlinks) is the consumer's responsibility.

The CLI's `env build` builds the base locally as `paleo/openclaw-test-base:<pkg-version>` and injects the tag into the consumer image via the `OPENCLAW_TEST_BASE_TAG` build arg.

That tag lives only in the local image store, which only a `docker`-driver Buildx builder reads. `docker build` always picks the docker driver, so the base image is safe, but `docker compose build` follows the selected builder: with a `docker-container` or `remote` builder the consumer `FROM` misses the store, falls back to the registry, and fails as `pull access denied`. The CLI therefore points `BUILDX_BUILDER` at the docker-driver builder, whose name follows the Docker context. An explicit `BUILDX_BUILDER` wins, and a selected builder that already reads the store is left alone.

The consumer-owned `Dockerfile` (dropped by `init`) does:

1. `FROM paleo/openclaw-test-base:${OPENCLAW_TEST_BASE_TAG}`
2. `COPY` the consumer's `package.json` + `package-lock.json` and `openclaw.json` into the image.
3. `npm ci --include=dev` — pulls the four `@alignfirst/openclaw-*` packages from the registry.
4. `npx openclaw plugins registry --refresh` so the gateway sees the loaded channels.
5. Optional consumer customizations (extra system packages, skills install, etc.).

The AlignDev consumer installs no skill, and its `agents.defaults.skills` allowlist is empty. The playbook comes from the mounted monorepo through `aligndev guide`, and the setup guide through `alignfirst setup guide`, both through the checkout's CLI wrappers. No GitHub-fetched guide or published older workspace kernel participates in acceptance. The image also runs `openclaw update repair` and `openclaw doctor --fix` to settle the plugin state OpenClaw defers since 2026.9.6.

`openclaw-test run` does **not** rebuild. Re-run `npm run env:build` after edits to `openclaw.json` or the consumer `Dockerfile`, or after bumping any `@alignfirst/openclaw-*` dependency.

`Dockerfile.base` overrides `/etc/profile`. OpenClaw's `exec` tool spawns `/bin/sh -lc <command>`, which sources `/etc/profile`. Alpine's stock profile resets PATH to a "safe" default that drops `/opt/openclaw-test/mocks/bin`, silently bypassing the shim — so only commands missing from the default PATH (e.g. `git`, not installed in Alpine) would end up shimmed. Overriding the profile keeps the shim first for every command.

## Compose include

The consumer ships a thin overlay that pulls in the package's base stack:

```yaml
include:
  - ./node_modules/@alignfirst/openclaw-test/docker-compose.yml
```

Compose v2.20+ required. The AlignDev overlay adds environment variables, bind mounts, and a gateway `entrypoint:` that imports the Codex credential and writes the aligndev settings before handing off. The base file owns the shared build context, volumes, healthchecks, and the service commands, including the gateway start line the overlay inherits.

The Codex home is mounted read-only. OpenClaw's importer needs a writable source directory, so [`scripts/gateway-entrypoint.sh`](../../aligndev-openclaw-tests/scripts/gateway-entrypoint.sh) copies `auth.json` into a temporary directory, imports only `auth:openai`, then deletes the copy. Independently of credential import, it invokes the thin `scripts/write-coding-agent-settings.ts` entry point with an explicit destination, `/home/assistant/.alignfirst/aligndev.settings.json`. The pure `scripts/coding-agent-settings.ts` helper accepts `CODING_AGENT=claude|codex|pi` and optional comma-separated `CODING_AGENT_MODELS`; a missing or invalid selector fails the start. It emits two profiles: `mock-agent`, with the selected `harness` and optional `models`, and an `openclaw` profile whose `defaultAgentProfile` names it. It adds the fixture projects root. OpenClaw's exec runtime sets `OPENCLAW_SHELL=exec`, so the assistant's harness resolves to `openclaw` and its profile selects `mock-agent`. Commands the runner execs in the gateway run outside that runtime and set `ALIGNDEV_ASSISTANT_HARNESS=openclaw`. An absent or empty model list leaves the native model policy unchanged, except under Pi, where the profile declares the fixture id `mock/contract-model`. Neither helper handles credentials or infers the child from OpenClaw's conversation provider. Selecting mocked Pi still leaves Terra/OpenClaw's mounted Codex credential import intact. It ends with `exec "$@"`, so the base stack stays the single owner of the gateway start line. The provider configuration routes that subscription credential to the ChatGPT Codex endpoint. See [Running the OpenClaw Tests](./running-openclaw-tests.md#configuration) for operator setup.

Path-shaped vars from `.env.local` (`OPENCLAW_WORKSPACE_DIR`, `OPENCLAW_CONFIG_PATH`, `OPENCLAW_TEST_SCENARIOS_DIR`, `OPENCLAW_TEST_ARTIFACTS_DIR`, `OPENCLAW_TEST_GATEWAY_LOGS_DIR`) are resolved by the CLI against the consumer's `cwd` before invoking Compose — otherwise Compose `include:` would resolve them relative to the package's compose file under `node_modules/`, breaking natural relative paths.

The CLI injects `OPENCLAW_TEST_PROJECT_DIR`, `OPENCLAW_TEST_PACKAGE_DIR`, `ASSISTANT_UID`, `ASSISTANT_GID` automatically.

## Mocked-CLI shim

The gateway's PATH is prepended at runtime with `/opt/openclaw-test/mocks/bin/`, where consumer-created symlinks point at one Node shim. The AlignDev consumer links `claude`, `codex`, `pi`, and `gh`; `aligndev` and `alignfirst`, including workspace/dev dispatch, run live from the mounted checkout. Fixture merged `alignfirst.json` recipes and project scripts have no workspace library dependency; scripts consume `ALIGNFIRST_WORKSPACE_CONTEXT` and its resolved `runtimeDir` for owned sidecars. Reset composes conventions with the template recipe, while lightweight conversion removes only recipe sections. Only the scenarios exercise `reset-fixture.mjs` and the template lockfile. `aligndev code` selects its child from the aligndev settings that the gateway entrypoint writes from `CODING_AGENT`, while all three coding-agent executables remain intercepted. No real Pi CLI or Pi credentials are needed for child mocks. Its Codex handler also serves `debug models --bundled`, so alias resolution requires neither a host Codex installation nor network access. `aligndev project list --json` scans the real fixture tree and its project configs, and spawns `alignfirst config --json`. The base image ships only the shim binary; a typical consumer line is `RUN for name in claude codex pi gh; do ln -sf mock-cli-shim "/opt/openclaw-test/mocks/bin/$name"; done`. The shim POSTs to `http://runner:43124/mock-cli/invoke` with `{ cli, argv, cwd, stdin }` and replays `{ stdout, stderr, exitCode }`.

The shared coding helper validates Pi's exact `--mode json [--model <selector>] [--session <native-id>]` argument order and stdin prompt. It emits a deterministic version-3 `session` header, assistant `message_end` records and authoritative `agent_settled` with a boolean `aborted`. Resume preserves the requested ID. Queued fixtures cover identity, malformed records, missing settlement, abort, provider error and authentication failure. Pi occupancy uses only the latest assistant's input, output, cacheRead and cacheWrite; it needs no Codex rollout file. Claude/Codex mocks also preserve resumed identity, and Codex retains its offline bundled-catalog handler.

The image exposes the copied scripts at `/opt/openclaw-test/src/scripts` through a symlink so mounted scenario helpers and the gateway writer import the same settings module. Local helper tests supply temporary native directories instead of writing container-only IPC paths. They feed generated streams into the built AlignDev adapters; parser-only permutations stay in the adapter suite. These checks establish mock contracts, not live Pi authentication, project trust, service-account permissions, deployment hardening or conversation-model behavior. Pi deployment and production headless background waiting remain blocked independently.

The sh wrapper at `/opt/openclaw-test/mocks/bin/mock-cli-shim` invokes the shim as `node mock-cli-shim.js "$0" "$@"`. The JS reads the symlink name from `argv[2]` (`/opt/openclaw-test/mocks/bin/git` → `git`). Without `"$0"`, the shim would see only the script path and reject every call as `unexpected call to mock-cli-shim.js`.

PATH prepend happens only at gateway runtime — the image build's own `npm install` still uses real `npm`.

Scenarios register handlers via `ctx.mockCli(name, handler)`. Return value: number → exit code; `void`/`undefined` → 0; throw → exit 1 with `handlerError` recorded. Re-registering the same name in one scenario throws. Any invocation with no matching handler **fails the scenario** with `failure.source = "cliMock"` and `message = "unexpected call to <cli>"`, even if no assertion ever ran after.

The runner binds a single in-flight `ConversationRegistry` per scenario; scenarios run serially through one gateway. Each invocation emits a `cliMock` `ReportEvent` carrying the full `CliMockCall` (argv, cwd, stdin, stdout, stderr, exitCode, durationMs, optional handlerError).

## Per-scenario isolation

Cross-cell hygiene is enforced at the container level (see "Per-cell hygiene" below); within one cell, the only isolation between tasks is the `conversationId` — minted fresh per task as `${scenarioId}-${channel}-${shortRand}` and exposed as `ctx.conversationId`. Scenarios must use `ctx.conversationId` everywhere they currently hard-code a value; metadata that needs to identify the project (e.g. a workspace playbook keying off project name) belongs in the inbound _text_, not in the conversation id.

The mock-cli `release()` quiet-drain is no longer load-bearing across cells (the host destroys the gateway container between them); it remains as a small belt-and-braces for the post-`markScenarioAsEnded` window inside one cell.

The harness does **not** provide a fixture reset. Scenarios that need to wipe and reseed on-disk state (e.g. the harness fixture tree under `/home/assistant/projects/`) ship a reset script in the consumer image and invoke it via `ctx.execInGateway(...)`. This is a physical test-fixture path, not a playbook location contract. The harness owns only the transport.

## Per-cell hygiene

The host CLI owns the matrix: the full `model × scenario × channel × iteration` expansion becomes a cell queue, dispatched to a pool of K worker stacks (`--parallel K`, default `OPENCLAW_TEST_PARALLEL`, fallback 1 — a serial run is a pool of 1). Worker `i` owns Compose project `<base>-w<i>` (`<base>` is the sanitized basename of the project dir, passed via `-p`). Named volumes are namespaced per project and no service publishes host ports, so stacks coexist freely. All three services carry an explicit shared `image:` (`OPENCLAW_TEST_CONSUMER_IMAGE`, injected as `<base>-openclaw-test:latest`), so K worker projects use one image instead of each deriving its own image name. The CLI builds only the `bus` service before worker startup; `gateway` and `runner` use the resulting shared tag. Building every service would make Compose execute three identical build targets concurrently.

Workers are created **lazily**: the per-cell `docker compose up -d --force-recreate --wait bus gateway` also creates a stack that isn't running yet, so `run` never issues an initial `up`. Each worker tracks the model its gateway booted on (`loadedModelId`) and recreates bus+gateway before a cell when `--reuse-stack` is off or the cell's model differs. Recreation drops in-process gateway state, the bus's in-memory event log, transient container `/tmp` files, and in-process caches that survive a SIGTERM-only restart. Each cell is then one `docker compose run --rm --use-aliases runner --scenario … --channel … --model-id … --model-ref … --iteration-index …` invocation. `run` tears down only the workers it created; `env up --parallel K` pre-warms workers, and the flag-less `env down` discovers and downs every `<base>-w<N>` project.

Per-worker resources ride **per-spawn env** (never `process.env` mutation), on every Compose invocation for that worker — recreate and runner alike, since Compose re-interpolates bind mounts each time:

- `OPENCLAW_CONFIG_PATH` — the rendered config of the cell's model. `--model <id|id,id,…|all>` resolves each bare id to a full `provider/model` ref via `OPENCLAW_TEST_MODELS` (`all` alphabetical, an explicit list in CLI order); the CLI renders that ref into `agents.entries.main.model` (`renderRuntimeConfig`, which also expands `${VAR}` secret refs, memoized one private file per model). The canonical `openclaw.json` is never mutated.
- `OPENCLAW_TEST_GATEWAY_LOGS_DIR` → `<gatewayLogsDir>/w<i>`, the per-worker gateway logs dir bind-mounted into the worker's gateway.
- `OPENCLAW_WORKSPACE_DIR` → `<projectDir>/.workers/w<i>/workspace`, a private copy refreshed (delete + re-copy from the canonical workspace) before every cell — workspace writes never leak across cells, and host edits to workspace files land on the next cell.

Rendered configs live under `$XDG_STATE_HOME/openclaw-test/<project-hash>/`, falling back to `~/.local/state/openclaw-test/<project-hash>/`. Directories use `0700`; config and ownership files use `0600`. The state root must be outside the consumer/package build contexts and output directories, including symlink aliases. State survives temporary-directory cleanup. Keep the same state home across commands so later cleanup can discover retained configs. Each config directory records its canonical project path, Docker daemon ID and creating PID. Collection considers only matching project/daemon ownership and skips configs belonging to another live command.

After successful `env up`, run teardown or the `env down`/rebuild sweep, collection inspects bind mounts on **all** containers on that daemon, including stopped and unrelated containers. It removes only unreferenced owned configs. Warm workers retain their current config; later runs collect superseded configs after recreation. Shared configs remain until their last container reference disappears. Failed/cancelled teardown retains configs for a later successful lifecycle operation. Failed or malformed Docker inspection also retains them without changing the matrix/teardown exit status. Collection does not migrate older unowned temp files. Concurrent orchestration of the same Compose project is not supported.

Scheduling: a worker under `--reuse-stack` first prefers a pending cell matching its loaded model (avoids the recreate); otherwise it takes the pending cell whose model has the fewest running cells (spreads providers, softens rate-limit bursts; tie → expansion order). Per-pair `--max-failures` bail is enforced host-side and is **best-effort**: once a pair's failures exceed N its remaining iterations are no longer dispatched, but in-flight cells of the pair finish and may overshoot by up to K−1. `--stop-on-fail` stops all dispatch and lets in-flight cells drain. The artifact dir name orders segments `model → scenario → channel` independently of dispatch order.

With `--parallel 1`, runner and recreate output stream inherited, as ever. With K > 1, each cell's output is captured to `<artifacts>/<runStamp>/cells/<leaf>.log` and the console gets one compact line per cell event (`[w<i>] <leaf> started` / `PASS`/`FAIL` with duration and cost); the summary is sorted by expansion order, not completion order.

The `openclaw-test-ipc` named volume (one per worker project) survives container recreation, so `exec-watcher` sweeps stale IPC files on startup — request, response, and transcript-dump files, `.tmp` variants included. The runner writes a `CellResult` JSON (`schemaVersion: 3`, carrying the selected `model`) to `<artifacts>/<baseStamp>/cells/<modelId>-<scenario>-<channel>[-#<iter>].json` before renaming its artifact dir; the host reads these to drive the matrix-level summary and total-cost lines. Missing/invalid file → cell counted as fail, warning logged, the matrix continues.

## Exec RPC

`ctx.execInGateway(argv, opts)` is the only way to run code inside the gateway container's PID namespace from a scenario. Implementation:

- A shared named volume `openclaw-test-ipc` is mounted at `/var/run/openclaw-test-ipc` on both `gateway` and `runner`.
- The gateway boots `/usr/local/bin/exec-watcher` (Node, stdlib only) in the background. The watcher polls `/var/run/openclaw-test-ipc/*.req.json` every 100 ms, atomically claims each request via `rename` to `<id>.req.json.processing`, spawns the wrapped command, and writes `<id>.res.json` atomically (`*.tmp` → `rename`).
- The runner writes the request (`{ id, argv, cwd?, env?, stdin?, timeoutMs }`) atomically and polls for the response, bounded by `timeoutMs + 5_000 ms`.
- stdout/stderr are buffered separately, capped at 1 MiB each, with a `\n…[truncated NN bytes]` marker on overflow.
- The watcher enforces `timeoutMs` (default 30 s) and on expiry SIGKILLs the child, recording `exitCode: 124`.
- Non-zero exits do **not** throw on the caller side. The caller decides how to interpret them.
- Internal watcher failure still emits a response (`exitCode: 255`) so the runner never hangs.

## Channel plugin internals

Each wrapper exposes two entries in its `package.json`:

- `openclaw.extensions` → `dist/index.js` — the runtime channel plugin (`defineBundledChannelEntry`).
- `openclaw.setupEntry` → `dist/setup-entry.js` — a setup-only plugin (`defineBundledChannelSetupEntry`).

Both are required. Without `openclaw.setupEntry`, the loader registers the plugin but `resolvePluginRegistrationPlan` skips the `setup-runtime` mode and the channel pipeline never calls `gateway.startAccount`. The setup plugin is a subset of the runtime plugin (`id`, `meta`, `capabilities`, `reload`, `configSchema`, `setup`, `config` — no `messaging` / `gateway` / `actions` / `message`); the loader's `mergeSetupRuntimeChannelPlugin` fills the rest at runtime.

Discovery is wired through `plugins.load.paths` in `openclaw.json`, pointing at the package directory inside the image (`/opt/openclaw-test/src/node_modules/@alignfirst/openclaw-{discord,slack}-mock`). Both plugins must be statically enabled via `plugins.entries["<id>"].enabled = true` — auto-enable for non-bundled (`origin: "config"`) plugins is timing-sensitive against `canStartConfiguredChannelPlugin`: the auto-enable mutation can fire after plan resolution checks `explicitlyEnabled`. Static `enabled: true` makes the check deterministic.

Both channels register together on every gateway boot. The runner selects which to drive per scenario. The runner accepts any channel id declared in `openclaw.json`'s `channels` block, plus the reserved `webchat` surface — pass `--channel <id>`, a comma-separated list `--channel id1,id2`, or `--channel all` to fan out across all of them.

`createChannelMockPlugin` in `channel-mock-core` takes `{ channelId, label, surface, autoThread, getRuntime }`. The two wrappers are ten-line modules that bind these knobs:

- `discord-mock` — `surface: "discord"`, `autoThread: false`. Full Discord-shaped surface (`send`, `thread-create`, `thread-reply`, `react`, `read`, `edit`, `delete`, `search`). `thread-create` posts an optional `text`/`message`/`content` atomically with the new thread. `read` takes its scope from `channelId`, `to` or the current channel and ignores `threadId`, as native Discord does. Free-form agent text without a tool call lands in the parent channel, unless the turn adopted a thread (see below).
- `slack-mock` — `surface: "slack"`, `autoThread: true`. Slack-shaped surface with `send`,
  `react`, `read`, `edit`, `delete`, `reactions`, and `search`; fake thread creation/rename actions
  remain disabled. Its action adapter prepares `send` for core delivery through the mock's message adapter. `replyToMode: "all"` is the compatibility default and routes an eligible root plus later replies through one thread session keyed by the root message ID. `"off"` keeps roots in the channel session and routes only explicit replies through a thread session. As in native Slack, a root turn's tool context names its own message as the current thread and its channel by bare ID, so core matches a threaded `send` rooted there as the turn's current-source reply.

Inbound metadata claims `Provider` / `Surface` / `OriginatingChannel` = the registered channel id, so the SDK routes tool-schema discovery back to the right plugin. Envelope targets follow the native surface: a Discord thread is `channel:<thread-id>`, while a Slack thread is `thread:<channel-id>/<thread-ts>`. The bus generates numeric snowflake-shaped thread IDs and records each thread's parent conversation. Transcript collection uses that ownership to include thread sessions without embedding scenario names in their IDs.

The mocks are external plugins, so the host's exact-current gate applies to their conversation-read actions. A heartbeat turn mints no message-action capability, and the gate denies `read` for any target; bundled Slack and Discord skip it through `providerOwnedReadGates` (see "Heartbeat and `agent`-method turns deny external-plugin reads" in [`openclaw-context-engineering.md`](./openclaw-context-engineering.md)). The takeover message arrives through a reply run that mints the capability. The playbook reads thread history to recover the request, then reads again before coding to catch human instructions that arrived during setup.

Discord thread adoption is mirrored from `extensions/discord/src/active-turn-thread-route.ts`. Each Discord-shaped inbound turn registers a route keyed by its session. A `thread-create` from that session, in the turn's channel and anchored on its triggering message, adopts the new thread: the turn's remaining final deliveries land in that thread without a reply reference. A `thread-reply` into the adopted thread adds `sourceReplyRoute: "current-source"` to its tool details, as `withAdoptedThreadReplyRoute` does, so core counts the turn's source reply as delivered. A Discord `send` into the thread stays untagged; native Discord sends it through core delivery, which compares the thread with the parent channel. The routes live in a process-wide slot, because OpenClaw may evaluate a plugin module twice in one gateway. The mock does not reproduce the draft-preview and progress retargeting that native adoption also performs.

Discord renames an existing thread through `send` with `threadName`, targeting the thread's own channel ID. `thread-reply` ignores `threadName`: `extensions/discord/src/actions/handle-action.ts` reads it for `send` only. The mock follows that distinction; rename assertions must check the stored thread title.

**Delivery semantics are the generic kernel's, and that is faithful.** The mocks dispatch through `runtime.channel.inbound.dispatchReply` with `replyPipeline: {}`; every payload the kernel hands to `delivery.deliver` becomes a bus message. Do not chase "missing" mid-turn posts in the mock: with an Anthropic model, OpenClaw itself withholds pre-tool narration (`phase: "commentary"`) from every channel — only turn finals and `message` tool-posts land, and the real Discord/Slack plugins get no more (investigated and settled 2026-07-28; see "Auto-stream delivers turn finals only on Anthropic" in [`openclaw-context-engineering.md`](./openclaw-context-engineering.md)). qwen/glm text is unphased and does stream mid-turn, so per-provider outbound counts legitimately differ.

Each `openclaw.plugin.json` declares a minimal `channelConfigs.<id>.schema` (`type: "object"`, `additionalProperties: true`) to silence the gateway's `channel plugin manifest declares <id> without channelConfigs metadata` warning. The static schema is intentionally permissive — the runtime plugin owns the real config schema via `buildChannelMockConfigSchema`. `label` / `selectionLabel` / `docsPath` / `blurb` still come from the runtime plugin.

## Webchat surface

`webchat` is the surface of the OpenClaw apps: the web Control UI, the desktop apps and the mobile apps. It is a reserved `--channel` id, included in `all`, and no channel plugin serves it. A `webchat` cell drives the gateway methods the apps use through `ctx.webchat` (`src/webchat.ts`). The bus-backed members of the context throw on that surface.

**Transport.** Each driver call runs `openclaw gateway call <method> --params '<json>' --json` in the gateway container, through the exec RPC. The harness gateway has `gateway.auth.mode: "none"`. A `cwd` outside the agent workspaces needs `operator.admin`; the CLI retries with that scope by itself, after a `FORBIDDEN` line in the gateway log.

**Conversations.** `createConversation` calls `sessions.create` without a message. The call then returns once a managed worktree is ready, and its result carries the checkout path and the `openclaw/<name>` branch. The checkout exists in the gateway container only; a scenario reads it through `execInGateway`. Home is `agent:main:main`. The driver resets it with `sessions.reset` before its first send in the cell; the reset keeps the session ID and leaves a `Reset` system message in the history.

**Replies.** `chat.send` returns at run start. Before sending, `send` records the highest history `seq` of the session, so only later replies count. `waitForReply` polls `chat.history` every 2 seconds. A reply is an assistant message with `stopReason: "stop"` and text, read as its joined text blocks; the gateway already hides silent replies from the history. Each new reply the driver reads becomes an `outboundReceived` entry once, and a match moves the session's cursor past it. A reply no wait read stays out of the report and appears in `transcripts.json` only.

**Transcripts.** The context collects every session key the driver touched. The runner passes them to the dump as `--session-key` flags, and the store selects those sessions by whole key: as a segment, `agent:main:main` would select every `agent:main:*` session. Quiescence, cost and `waitForAgentToolCall` thus see the app turns.

**Scenario surfaces.** A scenario declares its surfaces with `export const surfaces: readonly string[] = ["webchat"];`. The host reads that line with a regular expression and never runs the module, so the array holds string literals only. Without the export, a scenario supports every configured channel and not `webchat`. The cell expansion skips the unsupported pairs, and a scenario left with no cell fails the run before any spawn.

## What the harness cannot show

Facts established on ticket 80 about the limits of the mocks and the runner. Each one produced a result that looked green or red for the wrong reason.

- **Native read gates.** `providerOwnedReadGates` is honored for bundled plugins only. The mocks cannot show what native Slack or Discord return to a conversation read on a heartbeat or `agent`-method turn.
- **Target forms only the mock accepts.** The Slack mock splits a `thread:<channel>/<ts>` target; neither the outbound target normalizer nor the native Slack plugin does. A plugin relying on that form passes the suite and fails in production. Check every target shape against the native plugin source.
- **Slack root routing.** The Slack mock once kept an eligible root message in the channel session, while native Slack under `replyToMode: "all"` routes it straight into the thread session. Compare each routing rule with `threading.ts` before trusting a scenario.
- **A bare `system event` is not an exec completion.** The former A29 injected a generic system event to imitate the native exec-completion notice. They take different prompt branches, and the saved transcript shows the same `[OpenClaw heartbeat poll]` marker for both. Only the real chained process exiting produces the real notice, and OpenClaw's cooldown may defer that notice beyond any test window.
- **The scripted provider proves nothing about a model.** The deterministic plugin suite establishes delivery and persistence paths. Whether a conversation model follows the playbook is a separate question, answered only by model runs.
- **A scenario cannot see a turn end.** The context exposes tool calls and outbounds, never a turn's final `NO_REPLY` or `HEARTBEAT_OK`. Silence is asserted through a fixed quiet window, and a turn slower than the window passes the check vacuously.
- **No gateway restart inside a cell.** The runner recreates the stack per cell, so persistence across a restart belongs to the deterministic suite, with SIGKILL, preserved WAL/SHM files and a real process restart.
- **Attachment-only app replies.** The webchat driver reads a reply's text blocks. A reply that carries only an image is invisible to `waitForReply` and `expectNoReply`.
- **No Chromium in the image.** The `browser` tool loads and fails at use time.
- **Cost is partial.** No provider carries pricing in `openclaw.json`, so the agent cost always reads `$0`; only the judge cost is real, once its prices are set.
- **The 30-second mock run hides harm.** Sonnet ran ninety-six `alcode` executions in one day in the foreground with a 60-second timeout. Against a real coding agent those runs would be killed; against the mock they pass.

## Harness defect or product defect

A29 failed three times after fixes to two real harness races (a report wait that accepted progress, a baseline captured while a heartbeat turn was open). Only a clean 0/3 after those fixes established that the remaining failure was the product's: OpenClaw's stock heartbeat prompt. Fix the harness races first, then rerun; a product conclusion drawn while a harness race is open is worthless.

Assertions that passed for the wrong reason were a recurring class: a one-shot fault consumed by whichever outbound reached the bus first, a hard-coded bus URL, a `NO_REPLY` sweep reading a single page of events, options no scenario still checked. When an assertion goes green after a change, ask what it would take to make it red.

The rule for failing scenarios: never make a test pass by adding a mechanical kickoff message, suppressing a failure, removing an assertion or substituting a different session model. A mechanism failure found while working on the harness belongs to the plugin; report it rather than patching around it.

## Target normalizer + plugin-action vs send

OpenClaw's `normalizeMessageActionInput` runs before any `"to"`-mode plugin handler (`send`, `thread-create`, `thread-reply`, `react`, `read`, `edit`, `delete`). It rewrites `channelId` → `target` → `to` and deletes the original `channelId` key. A handler that reads `channelId` directly is broken-by-construction. `channel-mock-core`'s `resolveDestination` always reads `to` first.

Canonical destination param is `to`. Accepted shapes:

- `channel:<id>` or bare `<id>` (channel)
- `dm:<id>`
- `group:<id>`
- `thread:<channelId>/<threadId>`

Resolved in the order `to → target → channelId` to match the normalizer's output.

Plugin actions and prepared sends route through different handlers in `message-action-runner.ts`. Slack `send` uses `prepareSendPayload`, then core delivers it through the mock's message adapter and returns a `MessageSendResult` with `deliveryStatus`, `result.target`, `result.receipt.threadId`, and `messageDelivery`. Discord `thread-create` and `thread-reply` stay on the plugin path. `thread-create` reports `{ ok: true, thread }` and retains its parent-message anchor; a failure of its optional content is an explicit partial result. `thread-reply` reports `{ ok: true, result: { messageId, channelId } }`, like native Discord. The handoff plugin accepts only confirmed native results.

The AlignDev consumer sets Slack to `replyToMode: "off"`. Its parent channel session
posts one explicit native starter, calls `thread_handoff start`, then ends its turn on `NO_REPLY`. The plugin durably records and
dispatches `Take over this thread.` from `AlignFirst Service` as a reply run on the canonical target session. That session claims with `{ "action": "claim" }` and reads thread history before work. Scenario assertions correlate
tool calls by `AgentToolCall.sessionKey`, because target work may start before the parent turn
ends.

The shared fresh-session assertion binds the claim, history read, and lobster reaction by
tool-use ID within that target session. It rejects an earlier surface mutation, derives the reaction
target from the newest visible message in the read result, and confirms that the bus stores exactly
one reaction from `openclaw`. A01 applies it to a silent takeover; A17 applies it before active
multi-project delegation; A20 confirms that a later human message becomes the target; A23 applies it
to a human-created thread whose claim returns `none`. The internal service activation is absent from
bus history and cannot be selected.

The deterministic external-plugin suite uses the real OpenClaw executable pinned in the root lockfile, a scripted
local provider, the synthetic bus, and disposable state. Run it with
`KEEP_THREAD_HANDOFF_ARTIFACTS=1 npm run test:openclaw-integration --workspace
@alignfirst/service-openclaw-plugin`. Retained `/tmp/thread-handoff-*` fixtures include gateway and
provider logs plus `<stateDir>/thread-handoff/state.sqlite` (and any WAL/SHM crash files). Most tests share one gateway per surface, each with its own conversation. On both surfaces, it covers native background exec completion, and duplicate starts with same-session continuation. On Slack, it covers a human message delivered while the takeover turn runs and concurrent starts behind a running sibling turn. On Discord, it covers a retried native starter. A dedicated Slack gateway covers pending and post-claim restart recovery. The exec checks run a real background command through the gateway's `exec` tool, capture the trusted plugin-tool factory context with a test-only observer, and require a later completion claim and report in the canonical thread. No synthetic system event stands in for the process exit. A mentioning channel turn that ends on `NO_REPLY` after its starter must stay silent, without the isolated finalizer. A Discord control with the starter in `thread-create` must show the finalizer's answer in the thread.

The consumer's completion scenarios require the real chained process to exit, the final report to arrive, and the target thread to remain terminal and unchanged for three seconds. `scripts/inspect-thread.ts` records native completion evidence by matching the process prefix in a `prompt.submitted` runtime event and a successful `session.ended` with the same run ID. These native fields are diagnostic: OpenClaw may defer the notice beyond the test window, as described in [OpenClaw Context Engineering](./openclaw-context-engineering.md#heartbeat-cron-scratch-and-prompt).

`BindingMatchSchema` is strict-equality on `peer.id`. No catch-all binding without multi-account channel config. The judge agent (in OpenClaw config) is left config-only and never instantiated; the actual judge runs out-of-process from the runner, on the model set by `OPENCLAW_TEST_JUDGE_MODEL`.

## Artifacts & cost

Layout: `artifacts/<runStamp>/<modelId>-<scenario>-<channel>[-#<NN>][-<VERDICT>]/`.

- `-#<NN>` — iteration index, padded to the width of `--iterations`, prefixed with `#` so it reads distinctly from the model id's trailing digits. Omitted when `--iterations 1`.
- `<VERDICT>` — `PASS` / `FAIL`. Applied by **renaming the directory** after `report.json` lands. A directory with no verdict suffix means the run is pending or crashed before the rename.

Files per task:

- `scenario-log.jsonl` — appended live as the scenario runs, one `ReportEntry` per line, plus `{ entrySeq, augment }` patch lines whenever a nested field (`assertions`, `scenarioLog`, `failure`) is added to an existing entry. Readers fold patches onto entries by `entrySeq`; last write wins. `agentToolCall` entries are appended at the tail in `ts` order with `entrySeq` values continuing past the live entries'. Full tool result `content` is preserved here — never truncated.
- `report.json` — final `ScenarioReport`, written once at end. Merges live entries with `agentToolCall` entries and sorts the array by `ts`. `entrySeq` is the same identifier the jsonl uses, so a failure pointing at `entrySeq: 7` resolves to the same entry in both files. A long string `content`, or a `read` call's text content blocks, on `agentToolCall.result` is replaced by `truncatedContent` (60 chars + `…`) for compactness; the jsonl keeps the full value. Adds per-scenario `cost = { agentUsd, judgeUsd, totalUsd, agentTurns }`; `judgeUsd` and `totalUsd` are omitted when the judge cost is unknown.
- `transcripts.json` — the conversation's session transcripts (see below).
- `gateway.log` — the gateway's OpenClaw file log, `/tmp/openclaw/openclaw-<date>.log`, copied through the IPC volume at the end of the cell. Provider failures such as an HTTP 401 appear here and nowhere in the transcripts. Under `--reuse-stack` it also holds earlier cells' lines. A failed copy is a runner warning, not a cell failure.

Scenario verdict is reported as `result: ScenarioResult` (a discriminated union):

- `{ verdict: "pass" }` — clean run.
- `{ verdict: "fail", cause: "failedEntry", entrySeq, message }` — failure landed on an action entry; details live on the entry with the matching `entrySeq` (find it via `entries.find(e => e.entrySeq === N)`, not by array index).
- `{ verdict: "fail", cause: "error", source, errorName, message, stack? }` — failure with no associated entry (timeout before any agent action, runner error, etc.).

Entry kinds: `scenarioLog` · `inboundSent` · `outboundReceived` · `cliMock` · `agentToolCall`. Each entry is one action; assertions, scenario-log notes, and failures live as nested fields (`assertions: AssertionRecord[]`, `scenarioLog: ScenarioLogNote`, `failure: ScenarioFailure`) on the action entry they describe. `outboundReceived` captures every bus outbound for the conversation, not only the ones the scenario explicitly awaits; on `webchat`, it captures every reply the driver read. `agentToolCall` lives only in `report.json`.

Scenarios bind judges and attached logs to a specific action entry via `attachTo`:

```ts
const wait = await ctx.waitForOutbound(predicate, opts);
ctx.log({ attachTo: wait.entry, label: "follow-up received" });
await ctx.judgeLLM({ attachTo: wait.entry, message: wait.match.text, rubric, label });
```

Without `attachTo`, judges and other attachments fall back to the **current entry** — the most recently emitted agent-action entry (`outboundReceived` or `cliMock` / `agentToolCall`). `inboundSent` is scenario-emitted and does not update the current entry, so a `judgeLLM` call after `ctx.sendInbound(...)` still binds to whatever agent action preceded the inbound. Internal asserts (`assertRegex` / `assertEqual` / `assertLength`) are silent on success and only surface on failure — their `failure` lands on the current entry.

Authoritative types: `packages/openclaw-test/src/report.ts`.

OpenClaw (2026.8+) persists each session's transcript as SQLite rows in the gateway's per-agent store (`~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`, table `transcript_events`, with `session_nodes` mapping `session_key` → `current_session_id`). A session key can span several `session_windows` rows — compaction, reset, or recovery mints a successor session id — so the dump unions every window of the key, keeping earlier tool calls and costs across a mid-run rollover. The runner reads transcripts, not the trajectory diagnostics: the `trajectory_runtime_events` payloads run through OpenClaw's diagnostic projection, which caps the whole payload at ~64 nodes — a `model.completed` snapshot loses every message past the first few, so tool calls from any real turn are unrecoverable there. The transcript is the conversation record the gateway itself replays, appended per message — tool calls become visible as they happen, not at turn end.

Heartbeat user messages are normalized to `[OpenClaw heartbeat poll]`; inspect provider payloads to establish the live prompt, as explained in [OpenClaw Context Engineering](./openclaw-context-engineering.md#heartbeat-cron-scratch-and-prompt).

The store lives outside the shared mounts and dies with the per-cell stack recreation, so the runner extracts a conversation's session transcripts through the exec-watcher RPC: `transcript-dump.js` (in this package's dist, mounted into the gateway) queries the store with `node:sqlite` (session keys matched on the conversation ID and its bus-owned thread IDs, or whole against the webchat driver's keys) and writes the result as JSON into the shared IPC volume (stdout would hit the watcher's 1 MiB cap). The runner saves the fetched transcripts as `transcripts.json` in the cell's artifact dir for post-mortems.

A conversation spans **multiple sessions** — Discord's channel session plus a per-thread session (the thread session is where the real work happens), and any subagent sessions — each with its own transcript. Before computing cost, the runner waits for the transcripts to go **quiescent** (`waitForTranscriptQuiescence`): no new message across a settle window AND no session whose last message leaves a turn open (a tool result, or an assistant stop for tool use), bounded by a max wait. The transcript is appended per message, so the settle window alone would return between two tool calls of one turn; the open-turn gate holds until the turn-final assistant message — the one carrying its usage — has landed.

Cost: sum `usage.cost.total` over the assistant messages of every session, plus the judge's inline `usage` priced with `OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK` and `OPENCLAW_TEST_JUDGE_OUTPUT_USD_PER_MTOK`. Without both prices, the judge cost and the total are unknown. The transcript is written for every provider (OpenClaw computes the cost from the configured per-million-token pricing), so cost and tool-call parsing work under Anthropic, OpenRouter/Qwen, or any other provider.

Tool calls are read from the same transcripts: walk each session's messages (OpenClaw's neutral message shape — assistant `toolCall` blocks, `toolResult` messages) and union across sessions, deduped by `toolUseId`. Scenarios assert on these calls via `ctx.waitForAgentToolCall(predicate, { label })`, which polls the same aggregated view until a match appears and hard-fails on timeout.

Trajectory capture is default-on (disable with `OPENCLAW_TRAJECTORY=0` on the gateway). `OPENCLAW_RAW_STREAM=1` is opt-in for `raw-stream.jsonl`, which lands under `.gateway-logs/` (bind-mounted from `~/.openclaw/logs/`).

## Judge

`judgeLLM` calls its provider directly from the runner — no bus traffic, no gateway involvement. It
is not an OpenClaw agent. Its model comes from the required `OPENCLAW_TEST_JUDGE_MODEL`, which the
Compose stack forwards from the host. `run` checks every judge variable and key before it starts a stack, and the runner reads the prices before the scenario. LiteLLM-style `anthropic/` and `openrouter/` references are
supported. `OPENCLAW_TEST_JUDGE_EFFORT` optionally sets the reasoning effort.

Prefer structural assertions over `judgeLLM`; reserve the judge for free-form content claims.

## OpenClaw config quirks the harness depends on

- **`agents.entries.*.workspace`, not `workspaceDir`.** Agent entries read `workspace`.
- **`gateway.mode: "local"` required.** Without it, startup fails with `existing config is missing gateway.mode`.
- **`agents.defaults.heartbeat.target: "last"`.** The implicit owner-DM default prepends a one-time "First heartbeat alert" preamble to the first delivered heartbeat report (2026.8+), and the owner route never resolves to a group. Scenarios assert heartbeat reports in the conversation under test, which `"last"` targets.
- **`agents.defaults.heartbeat.prompt` is unset.** Generic heartbeats use OpenClaw's stock prompt. Native exec completions use a separate runtime prompt. A generic injected `system event` is therefore unsuitable evidence for exec-completion behavior.

## Scenario loading

Scenarios are `.ts` files under `scenarios/`, default-export `async (ctx: ScenarioContext) => void`. Loaded at runtime by Node 26's built-in TypeScript stripping (the image uses Node 26). Stick to the strip-compatible subset: type annotations, `as`, `satisfies`, generics, interfaces. Avoid `enum`, `namespace`, constructor parameter properties, decorators, `import =`.

`discoverScenarios()` filters on `.ts` suffix on file entries only — directories under `scenarios/` (e.g. `_lib/`) are ignored, which is the idiomatic place for shared scenario helpers.

## See also

- Each package's `README.md` — actionable usage.
- `packages/openclaw-test/src/context.ts` — `ScenarioContext` definition.
- `packages/openclaw-test/src/report.ts` — authoritative event/report types.
