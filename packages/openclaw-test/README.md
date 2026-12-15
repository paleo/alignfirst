# @alignfirst/openclaw-test

Dockerised regression-test harness for OpenClaw workspaces. Drives the agent through two synthetic channels (`discord-mock`, `slack-mock`) or the OpenClaw apps' `webchat` surface, and asserts the results.

Pair with [`@alignfirst/openclaw-channel-mock-core`](https://www.npmjs.com/package/@alignfirst/openclaw-channel-mock-core), [`@alignfirst/openclaw-discord-mock`](https://www.npmjs.com/package/@alignfirst/openclaw-discord-mock), [`@alignfirst/openclaw-slack-mock`](https://www.npmjs.com/package/@alignfirst/openclaw-slack-mock).

For internals (topology, Dockerfile pair, mocked-CLI shim, channel plugin mechanics, OpenClaw quirks), see [openclaw-test-architecture.md](https://github.com/paleo/alignfirst/blob/main/docs/openclaw-assistant/openclaw-test-architecture.md).

## Install

```sh
npm i -D @alignfirst/openclaw-test @alignfirst/openclaw-channel-mock-core @alignfirst/openclaw-discord-mock @alignfirst/openclaw-slack-mock openclaw
```

Requires Docker Compose. The host CLI supports the Node versions in `engines.node` or Bun 1.4.4, the tested Bun baseline. The container-only `bus` and `runner` commands load the OpenClaw dependency graph on demand. That graph uses APIs absent from older Bun releases; Bun 1.3.3 is incompatible.

Published bins retain Node shebangs, so ordinary `bunx @alignfirst/openclaw-test` runs Node when it is installed and Bun when Node is absent. `bunx --bun @alignfirst/openclaw-test` selects Bun explicitly (`bun x --bun` is equivalent). Direct `bun <installed-entry.mjs>` and project scripts launched with `bun --bun run <script>` also preserve Bun. This covers the host CLI, not Docker, OpenClaw or native coding agents running under Bun. Containers retain Node 26 and npm.

## Init

```sh
npx -y @alignfirst/openclaw-test init <project-dir>
```

Adds the four `package.json` scripts (`env:build`, `env:up`, `env:down`, `e2e`) if missing, and drops four files:

- `openclaw.json` — gateway config (mode `local`, both channel plugins enabled, main agent placeholder, container-local log).
- `.env.local.example` — copy to `.env.local` and fill in; its comments document every variable.
- `docker-compose.yml` — thin overlay that `include:`s the base stack from `node_modules/`.
- `Dockerfile` — consumer-owned; its comments document the common customizations (system tools, mock-CLI symlinks, fixtures, reset scripts).

For a Bun host, run `bunx --bun @alignfirst/openclaw-test init <project-dir>`. New scripts explicitly run the installed local entry through Bun; existing scripts remain unchanged. Follow init's UID/GID-matched Docker Node/npm preparation command to create the consumer's `package-lock.json`, then use `bun --bun run env:build`. A Bun lockfile alone does not satisfy the generated Dockerfile's `npm ci` contract.

## Configure

Edit `openclaw.json`:

- `logging.file` — keep `/tmp/openclaw/openclaw-harness.log` so each cell archives `gateway.log`. Add this setting to existing harnesses upgrading to OpenClaw 2026.12.12; the host default now writes under its state directory.
- `agents.entries.main.model` — a placeholder: `run` and `env up` overwrite it with the selected model's ref.
- Model IDs — write each as a whole-string `${VAR}` reference set in `.env.local`, for example `"id": "${OPENCLAW_TEST_OPENAI_MODEL}"`. A provider whose model ID or `apiKey` resolves empty is dropped from the rendered config.
- `agents.entries.main.workspace` — host path to your OpenClaw workspace. Field name is **`workspace`**, not `workspaceDir`.
- `channels.slack-mock.replyToMode` — `"all"` (default) routes eligible roots and replies through
  one thread session; `"off"` leaves root turns in the channel session and threads only explicit
  replies. `blockStreaming: true` keeps streamed replies as one bus message.

## Env vars (`.env.local`)

```sh
ANTHROPIC_API_KEY=sk-ant-… # Required for an Anthropic agent or judge.
OPENROUTER_API_KEY=sk-or-… # Required for an OpenRouter agent or judge.
OPENCLAW_WORKSPACE_DIR=/path/to/your/openclaw-workspace

# Model catalog: full LiteLLM refs. `run --model` picks by bare id (suffix after the last "/").
# `env up` and a run without `--model` use OPENCLAW_DEFAULT_TEST_MODEL.
OPENCLAW_TEST_MODELS=anthropic/model-a,custom-openrouter/vendor/model-b
OPENCLAW_DEFAULT_TEST_MODEL=model-a

# Judge: see "Judge model" below.
OPENCLAW_TEST_JUDGE_MODEL=anthropic/judge-model
```

See `.env.local.example` for the optional overrides (paths, raw stream log).

## Scenarios

Drop scenarios under `scenarios/<id>.ts`: each default-exports `async (ctx: ScenarioContext) => void`. A scenario that drives the apps declares its surfaces with `export const surfaces: readonly string[] = ["webchat"];`. The host reads that line without running the module, so the array must hold string literals. Without the export, a scenario runs on every configured channel and not on `webchat`. They are loaded by Node's built-in TypeScript stripping: no `enum`, `namespace`, decorators, ctor parameter properties. Shared helpers must go under subdirectories (e.g. `scenarios/_lib/`).

Project fixtures and their reset logic are consumer concerns — ship a reset script in your consumer image and invoke it via `ctx.execInGateway(...)`.

`ScenarioContext` primitives (authoritative types: `src/context.ts`):

- `channel`, `conversationId`, `accountId` — per-task isolation; never hard-code a conversation id.
- `busUrl` — the bus the gateway talks to, for direct bus calls such as `failNextQaBusOperation`.
- `webchat` — the app driver, on the `webchat` surface only: `homeKey`, `createConversation({ label?, cwd?, worktree? })`, `send(sessionKey, text)`, `waitForReply(sessionKey, predicate, { timeoutMs? })`, `expectNoReply(sessionKey, { withinMs })`. The bus members below throw on that surface.
- `sendInbound(input)` — push an inbound message on the bus.
- `createThread(input)` — seed a thread the bot did not open, as a surface user creating one; returns its id for `sendInbound`.
- `waitForOutbound(predicate, opts)` — await a matching outbound; fails fast on unmatched outbounds or mock-CLI silence.
- `poll`, `expectNoOutbound`, `getCursor` — bus consumers.
- `assertRegex`, `assertEqual`, `assertLength` — structural assertions.
- `judgeLLM({ message, rubric, label, attachTo? })` — LLM judgement, bound to an action entry.
- `mockCli(name, handler)` — intercept the gateway's CLI calls (`git`, `claude`, …); unregistered calls fail the scenario.
- `execInGateway(argv, opts)` — run a command inside the gateway container.
- `log(...)` — scenario log entry, free-standing or attached to an action.

Prefer structural assertions over `judgeLLM`; reserve the judge for free-form content claims.

Examples: [openclaw-assistant-tests/scenarios](https://github.com/paleo/alignfirst/tree/main/openclaw-assistant-tests/scenarios).

## Run

```sh
npm run env:build                                                  # build base + consumer image
npm run env:up                                                     # (optional) keep bus + gateway warm across iterative runs
npm run e2e -- --channel all <scenario>                             # one scenario, every surface it supports
npm run e2e -- --channel all --all                                  # every scenario, every surface it supports
npm run e2e -- --channel discord-mock <scenario>                    # restrict to one channel
npm run e2e -- --channel webchat <scenario>                         # the apps' surface
npm run e2e -- --channel all --model model-b <scenario>              # pick a model by bare id
npm run e2e -- --channel all --model model-a,model-b <s>             # a comma list of bare ids
npm run e2e -- --channel all --model all <scenario>                 # run every model in OPENCLAW_TEST_MODELS
npm run e2e -- --channel all --iterations 5 <scenario>              # repeat each (scenario, channel) pair 5×
npm run e2e -- --channel all --iterations 5 --max-failures 1 <s>    # abort a pair after >1 failure
npm run e2e -- --channel all --iterations 10 --parallel 4 <s>       # run up to 4 cells concurrently
npm run e2e -- --channel discord-mock --reuse-stack <s>             # skip per-cell bus+gateway recreation
npm run env:down                                                   # tear down all worker stacks
```

`run` auto-starts the worker stacks it needs and tears down the ones it started; an explicit `env:up` beforehand keeps them warm across runs.

Rebuild (`npm run env:build`) after editing `openclaw.json` or the `Dockerfile`, or after bumping any `@alignfirst/openclaw-*` dependency.

The run skips the (scenario, surface) pairs a scenario does not support, and fails before any cell when a scenario keeps none. Cells run serially per worker stack. Exit 0 iff every pair passes. Artifacts land under `artifacts/<runStamp>/` — see the [architecture doc](https://github.com/paleo/alignfirst/blob/main/docs/openclaw-assistant/openclaw-test-architecture.md).

### Parallel runs

`--parallel K` (default `OPENCLAW_TEST_PARALLEL` from `.env.local`, fallback 1; the flag wins) runs up to K cells concurrently, each on its own worker Compose stack — project `<project>-w<i>`, all sharing one image. Iterations of one pair parallelize too, so flakiness measurements (`--iterations N`) are the primary win. With K > 1, per-cell output is captured to `artifacts/<runStamp>/cells/<leaf>.log` and the console shows one compact line per cell event.

Each worker gets its own gateway logs dir (`.gateway-logs/w<i>/`) and a private workspace copy under `.workers/`, refreshed from `OPENCLAW_WORKSPACE_DIR` before every cell. Add `.workers/` to your `.gitignore` and `.dockerignore`.

`env up -- --parallel K` pre-warms K workers. `env down` takes no flag: it discovers every `<project>-w<N>` stack and tears them all down, including orphans from a crashed run.

**Upgrading from a pre-parallel version:** stacks now run under per-worker Compose project names, so the old un-suffixed project is orphaned. Tear it down once with `docker compose down` from the project dir.

## Channels

- `discord-mock` — full Discord-shaped surface; no auto-thread.
- `slack-mock` — Slack-shaped surface with `send`, `react`, `read`, `edit`, `delete`, `reactions`,
  and `search`. It supports `replyToMode: "off" | "all"`; fake thread creation/rename actions stay
  disabled.

- `webchat` — the surface of the OpenClaw apps, reserved and included in `all`. No channel plugin serves it: `ctx.webchat` calls the gateway methods the apps use (`sessions.create`, `chat.send`, `chat.history`, `sessions.reset`) through `openclaw gateway call` in the gateway container. The gateway needs `gateway.auth.mode: "none"` or an operator token in that container.

Assert on `conversation.id` / `threadId`, not envelope formatting.

## Judge model

The judge is **not** an OpenClaw agent: configure it in `.env.local`, not in `openclaw.json`. The base stack passes these variables to the `runner` service:

- `OPENCLAW_TEST_JUDGE_MODEL` — required. An OpenRouter ref, `openrouter/<vendor>/<model>`, billed to `OPENROUTER_API_KEY`, or an Anthropic ref, `anthropic/<model>`, billed to `ANTHROPIC_API_KEY`. `run` refuses to start without it, and checks every judge variable and key before it starts a stack.
- `OPENCLAW_TEST_JUDGE_EFFORT` — optional reasoning effort: `low`, `medium`, `high`, `xhigh` or `max`; OpenRouter also accepts `none` and `minimal`. Unset, the request sends no effort, and OpenRouter requests send `temperature: 0`.
- `OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK`, `OPENCLAW_TEST_JUDGE_OUTPUT_USD_PER_MTOK` — optional judge prices, in USD per million tokens. Without both, reports show the judge cost as unknown.

## Attribution

The runner package contains no upstream-adapted code. See sibling packages' `NOTICE.md` for OpenClaw attribution covering the channel plugins.
