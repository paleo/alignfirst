# @alignfirst/openclaw-test

## 0.25.6

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.
- Updated dependencies [3c75f54]
  - @alignfirst/docmap@0.16.1
  - @alignfirst/openclaw-channel-mock-core@0.13.1
  - @alignfirst/openclaw-discord-mock@0.7.1
  - @alignfirst/openclaw-slack-mock@0.7.1

## 0.25.5

### Patch Changes

- Updated dependencies [3b463b9]
  - @alignfirst/docmap@0.16.0

## 0.25.4

### Patch Changes

- 924a508: The exec watcher answers an unparsable request under the ID of its file, so the runner gets the error at once instead of timing out, and its startup sweep also removes stale `.req.json.tmp` files.
- Updated dependencies [e5d2a19]
  - @alignfirst/docmap@0.15.0

## 0.25.3

### Patch Changes

- 6ae7f73: Fixed agent `exec` and gateway log archiving on OpenClaw 2026.12.12. In existing harnesses, set `logging.file` to `/tmp/openclaw/openclaw-harness.log`.
- 96ae561: Upgraded runtime dependencies: TypeBox 1.4.9, and the Anthropic SDK 1.21 and OpenAI SDK 7.74 used by the judge.
- Updated dependencies [6ae7f73]
- Updated dependencies [6ae7f73]
- Updated dependencies [6ae7f73]
- Updated dependencies [96ae561]
  - @alignfirst/openclaw-discord-mock@0.7.0
  - @alignfirst/openclaw-channel-mock-core@0.13.0
  - @alignfirst/openclaw-slack-mock@0.7.0

## 0.25.2

### Patch Changes

- Updated dependencies [f120ea7]
- Updated dependencies [f120ea7]
  - @alignfirst/docmap@0.14.0

## 0.25.1

### Patch Changes

- ef4f0bc: Improved documentation about the AlignFirst Assistant, formerly AlignDev.

## 0.25.0

### Minor Changes

- b8fd442: Breaking: the harness requires two variables. `OPENCLAW_TEST_JUDGE_MODEL` selects the judge, which no longer defaults to a model; `run` checks it, the judge effort, prices and API key before starting any stack. `OPENCLAW_DEFAULT_TEST_MODEL` sets the main agent model of `env up`, which fails before building images when it is unset. The judge effort comes from the optional `OPENCLAW_TEST_JUDGE_EFFORT`, and the judge prices from `OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK` and `OPENCLAW_TEST_JUDGE_OUTPUT_USD_PER_MTOK`; without both prices, reports show the judge cost as unknown. The runner also drops a provider whose model ID resolves empty. Configuration errors print without a stack trace.

### Patch Changes

- 27af2d8: Upgraded runtime dependencies: TypeBox 1.4.7, and the Anthropic SDK 1.14 and OpenAI SDK 7.65 used by the judge.
- Updated dependencies [b8fd442]
- Updated dependencies [fc926fc]
- Updated dependencies [27af2d8]
  - @alignfirst/openclaw-channel-mock-core@0.12.0
  - @alignfirst/docmap@0.13.1
  - @alignfirst/openclaw-discord-mock@0.6.8
  - @alignfirst/openclaw-slack-mock@0.6.8

## 0.24.2

### Patch Changes

- Updated dependencies [d440e00]
  - @alignfirst/docmap@0.13.0

## 0.24.1

### Patch Changes

- 55705b8: Updated the default judge to Haiku 5.5, including low-effort requests, a larger default output budget and prompt-length pricing.
- 55705b8: Made host CLI startup lighter by loading bus and runner implementations only for their commands.
- 55705b8: Updated OpenClaw compatibility to 2026.10.9 and schema dependencies. Node now requires 24.22.1+ on the 24.x line or 26.12.1+. Updated the judge SDKs and removed sampling parameters from direct Anthropic requests.
- Updated dependencies [55705b8]
  - @alignfirst/openclaw-channel-mock-core@0.11.3
  - @alignfirst/openclaw-discord-mock@0.6.7
  - @alignfirst/openclaw-slack-mock@0.6.7

## 0.24.0

### Minor Changes

- 8d9b706: Added Bun CLI execution with runtime-preserving follow-up commands. Use `bunx --bun` for published CLIs or `bun --bun run` for project scripts on Bun-only hosts.
- 8d9b706: Added the `webchat` surface: scenarios drive OpenClaw app conversations through `ctx.webchat`, and declare the surfaces they support with `export const surfaces`.

### Patch Changes

- Updated dependencies [8d9b706]
  - @alignfirst/docmap@0.12.0

## 0.23.4

### Patch Changes

- 205715a: Updated OpenClaw compatibility to 2026.10.5, including trusted Slack routing for native exec completion claims, TypeBox to 1.4.2 and the judge SDKs; pinned generated pnpm setup to 12.14.0.
- Updated dependencies [205715a]
  - @alignfirst/openclaw-channel-mock-core@0.11.2
  - @alignfirst/openclaw-discord-mock@0.6.6
  - @alignfirst/openclaw-slack-mock@0.6.6

## 0.23.3

### Patch Changes

- Updated dependencies [9835d7e]
  - @alignfirst/openclaw-channel-mock-core@0.11.1
  - @alignfirst/openclaw-discord-mock@0.6.5
  - @alignfirst/openclaw-slack-mock@0.6.5

## 0.23.2

### Patch Changes

- de96381: Renamed the AlignFirst Dev Kit to AlignDev; its OpenClaw deployment is AlignDev for OpenClaw. The product page moved to <https://alignfirst.paroi.tech/aligndev>.

## 0.23.1

### Patch Changes

- Updated dependencies [2245262]
  - @alignfirst/openclaw-channel-mock-core@0.11.0
  - @alignfirst/openclaw-discord-mock@0.6.4
  - @alignfirst/openclaw-slack-mock@0.6.4

## 0.23.0

### Minor Changes

- 7af8fd1: Archived the gateway's OpenClaw log as `gateway.log` in each cell's artifact directory.

### Patch Changes

- Updated dependencies [7af8fd1]
  - @alignfirst/openclaw-channel-mock-core@0.10.3
  - @alignfirst/openclaw-discord-mock@0.6.3
  - @alignfirst/openclaw-slack-mock@0.6.3

## 0.22.0

### Minor Changes

- ff57cfa: Changed the default judge model to `openrouter/anthropic/claude-haiku-4.5`, billed to `OPENROUTER_API_KEY`.

### Patch Changes

- ff57cfa: Fixed transcript reads on OpenClaw 2026.9.6, which stores larger transcript events compressed.
- Updated dependencies [ff57cfa]
  - @alignfirst/openclaw-channel-mock-core@0.10.2
  - @alignfirst/openclaw-discord-mock@0.6.2
  - @alignfirst/openclaw-slack-mock@0.6.2

## 0.21.1

### Patch Changes

- 34b5c46: Updated the Anthropic SDK used by the judge to 0.127.
- 34b5c46: Fixed the consumer image build failing with `pull access denied` when the selected Buildx builder does not use the `docker` driver.
- Updated dependencies [34b5c46]
  - @alignfirst/openclaw-channel-mock-core@0.10.1
  - @alignfirst/openclaw-discord-mock@0.6.1
  - @alignfirst/openclaw-slack-mock@0.6.1

## 0.21.0

### Minor Changes

- 30b9db6: Moved to the `@alignfirst` npm scope. `alignfirst` itself stays unscoped, and the previous names are deprecated and receive no further releases.
  
  Replace the `@paleo/` prefix in your dependencies, then in the two scaffolded files that hardcode the scope as a path: the `include` of `./node_modules/@alignfirst/openclaw-test/docker-compose.yml` in `docker-compose.yml`, and `plugins.load.paths` under `node_modules/@alignfirst/openclaw-{discord,slack}-mock` in `openclaw.json`. A bumped dependency alone leaves `openclaw-test env up` failing on a missing Compose include, with the mock channels unloaded.
- 30b9db6: Renamed the gateway container user from `claw` to `assistant`. The home directory moves from `/home/claw` to `/home/assistant`, and the `CLAW_UID` and `CLAW_GID` build arguments become `ASSISTANT_UID` and `ASSISTANT_GID`. Consumers must update their `Dockerfile`, `docker-compose.yml` and any mount path that targets the gateway home.

### Patch Changes

- 30b9db6: Added the `homepage` field pointing to https://alignfirst.paroi.tech, and a link to the product page in the README of each presented product.
- Updated dependencies [30b9db6]
- Updated dependencies [30b9db6]
  - @alignfirst/openclaw-channel-mock-core@0.10.0
  - @alignfirst/openclaw-slack-mock@0.6.0
  - @alignfirst/openclaw-discord-mock@0.6.0

> Version 0.20.0 and every version below it was published as `@paleo/openclaw-test`.

## 0.20.0

### Minor Changes

- ab0b032: Added `ScenarioContext.createThread`, so a scenario can open a thread the way a human does, and a `threadTitle` passthrough on `sendInbound`.

## 0.19.1

### Patch Changes

- c6ff65d: Keep externally managed gateway configurations authoritative during startup.

## 0.19.0

### Minor Changes

- bf37177: Added OpenRouter-compatible judge models with provider-specific credentials and cost reporting.

## 0.18.0

### Minor Changes

- 348c407: Required OpenClaw 2026.9.3 and Node 24.16+ or 26; the test image now runs Node 26.

### Patch Changes

- 348c407: Generate numeric thread IDs and retain their tool calls and costs in scenario reports through explicit bus ownership.
- Updated dependencies [348c407]
- Updated dependencies [348c407]
- Updated dependencies [348c407]
  - @alignfirst/openclaw-channel-mock-core@0.9.0
  - @alignfirst/openclaw-slack-mock@0.5.0
  - @alignfirst/openclaw-discord-mock@0.5.0

## 0.17.0

### Minor Changes

- 6d72df2: Added `ctx.busUrl` to `ScenarioContext` for direct test-bus calls.

### Patch Changes

- 6d72df2: Fixed the pnpm fixture-install example for current pnpm releases.
- Updated dependencies [6d72df2]
- Updated dependencies [6d72df2]
  - @alignfirst/openclaw-channel-mock-core@0.8.0
  - @alignfirst/openclaw-slack-mock@0.4.0
  - @alignfirst/openclaw-discord-mock@0.4.0

## 0.16.0

### Minor Changes

- ac9b4c5: OpenClaw 2026.8 support. `ctx.getAgentToolCalls()` is now async, each cell archives `transcripts.json` instead of a `trajectory/` directory, `waitForOutbound`'s CLI-silence fail-fast default grew from 30s to 60s, and model-selected runs reject the retired `agents.list` config shape — migrate to `agents.entries`.

### Patch Changes

- Updated dependencies [ac9b4c5]
  - @alignfirst/openclaw-channel-mock-core@0.7.0
  - @alignfirst/openclaw-discord-mock@0.3.8
  - @alignfirst/openclaw-slack-mock@0.3.8

## 0.15.5

### Patch Changes

- 2877daa: Built the shared consumer image once before parallel workers start.
- 2877daa: Fixed two false-failure sources: `waitForOutbound`'s CLI-mock grace fail-fast now arms only on CLI calls made during the wait, disarms on any observed outbound, and defaults to 30s; trajectory parsing now falls back to a session's newest usable snapshot when its latest event is byte-capped, instead of dropping the session's tool calls.

## 0.15.4

### Patch Changes

- a0cf80e: No functional change. Released to exercise the publishing pipeline.

## 0.15.3

### Patch Changes

- 801309f: Updated `@anthropic-ai/sdk` to 0.120.0, pinned to the exact version.
- Updated dependencies [801309f]
  - @alignfirst/openclaw-channel-mock-core@0.6.1
  - @alignfirst/openclaw-discord-mock@0.3.7
  - @alignfirst/openclaw-slack-mock@0.3.7

## 0.15.2

### Patch Changes

- e86c527: Clarified that model runs require provider credentials, including non-API-key authentication.

## 0.15.1

### Patch Changes

- 705363d: The judge's Anthropic client now retries up to 5 times, riding out transient container DNS failures instead of failing the cell.
- Updated dependencies [1470b76]
  - @alignfirst/openclaw-channel-mock-core@0.6.0
  - @alignfirst/openclaw-discord-mock@0.3.6
  - @alignfirst/openclaw-slack-mock@0.3.6

## 0.15.0

### Minor Changes

- c8f0083: Agent tool calls now carry the `sessionKey` of the session that made them, and `ScenarioContext` gains `getAgentToolCalls()` for one-shot sweeps over the trajectory.

## 0.14.1

### Patch Changes

- Report `cost` now sits between `durationMs` and `result` in `report.json` (field order only; `schemaVersion` unchanged).

## 0.14.0

### Minor Changes

- Export the `BusMessage` type, so scenarios can annotate the messages returned by `poll` and `waitForOutbound`.

## 0.13.0

### Minor Changes

- 1298d34: Parallel runs: `run --parallel <K>` and `env up --parallel <K>` (default `OPENCLAW_TEST_PARALLEL`) run matrix cells concurrently on K worker Compose stacks (`<project>-w<i>`); the flag-less `env down` tears them all down. Gitignore the new `.workers/` directory. One-time upgrade step: run `docker compose down` once on the legacy un-suffixed Compose project.

### Patch Changes

- Updated dependencies [0290042]
- Updated dependencies [0290042]
- Updated dependencies [53fc35d]
  - @alignfirst/openclaw-channel-mock-core@0.5.0
  - @alignfirst/openclaw-discord-mock@0.3.5
  - @alignfirst/openclaw-slack-mock@0.3.5

## 0.12.2

### Patch Changes

- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.4.0
  - @alignfirst/openclaw-discord-mock@0.3.4
  - @alignfirst/openclaw-slack-mock@0.3.4

## 0.12.1

### Patch Changes

- aced48c: Fix the intermittent post-verdict runner hang. The QA-bus long-poll now runs under a client-side `AbortController` (server hold + 2s) so a wedged bus or half-open connection surfaces as an empty poll and the caller's deadline loop keeps ticking instead of hanging forever. On shutdown the mock CLI server force-closes lingering keep-alive sockets (`closeAllConnections`) so `close()` resolves at once rather than waiting on an idle-open connection.
- Updated dependencies [aced48c]
  - @alignfirst/openclaw-channel-mock-core@0.3.2
  - @alignfirst/openclaw-discord-mock@0.3.3
  - @alignfirst/openclaw-slack-mock@0.3.3

## 0.12.0

### Minor Changes

- Aggregate trajectory across all conversation sessions (channel + thread + subagents) so reports and cost capture every turn, not just the first. Adds `ctx.waitForAgentToolCall` for asserting agent tool calls.

## 0.11.0

### Minor Changes

- 4107ff1: `init` now adds the four `package.json` scripts (`env:build`, `env:up`, `env:down`, `e2e`) when missing — existing scripts are never overwritten — and prints the next steps. Simplified README.

## 0.10.0

### Minor Changes

- Switched test harness to OpenRouter (Qwen 3.6 Plus)

## 0.9.0

### Minor Changes

- Compact `report.json` (full values stay in `scenario-log.jsonl`): truncate `read` tool result content, and replace the `scenarioLog` note's `prefix`/`message` with `label?`/`extra?` so it no longer echoes the entry's `text`.

## 0.8.1

### Patch Changes

- Cell names lead with the model, then the scenario

## 0.8.0

### Minor Changes

- 7d1b19f: Cell dir names now order segments `scenario → model → channel` with a `#`-prefixed iteration (`…-<model>-<channel>-#<NN>`); `--model`/`--channel` `all` sort alphabetically, explicit lists dedupe in CLI order (model still runs outermost).

## 0.7.0

### Minor Changes

- 635dc4a: `run --model` now accepts a comma list of bare ids (e.g. `--model claude-sonnet-4-6,qwen3.6-plus`), matching `--channel`. Both flags dedupe repeated ids.

## 0.6.1

### Patch Changes

- 9cbaaff: Run the LLM judge at `temperature: 0` for deterministic verdicts.

## 0.6.0

### Minor Changes

- `ScenarioReport` schema bumped to `schemaVersion: 2`. Cleaner separation of concerns between the two artifact files.

## 0.5.2

### Patch Changes

- Silence two cosmetic warnings on a fresh consumer `env:build`.
- Updated dependencies
  - @alignfirst/openclaw-discord-mock@0.3.2
  - @alignfirst/openclaw-slack-mock@0.3.2

## 0.5.1

### Patch Changes

- Improved CLI argument handling
- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.3.1
  - @alignfirst/openclaw-discord-mock@0.3.1
  - @alignfirst/openclaw-slack-mock@0.3.1

## 0.5.0

### Minor Changes

- Enhanced OpenClaw test packages

### Patch Changes

- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.3.0
  - @alignfirst/openclaw-discord-mock@0.3.0
  - @alignfirst/openclaw-slack-mock@0.3.0

## 0.4.1

### Patch Changes

- Improved documentation
- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.2.3
  - @alignfirst/openclaw-discord-mock@0.2.3
  - @alignfirst/openclaw-slack-mock@0.2.3

## 0.4.0

### Minor Changes

- 08e6d7a: Ships a consumer-agnostic `Dockerfile.base` and a consumer `templates/Dockerfile` that `FROM`s it.

## 0.3.2

### Patch Changes

- Addressed CLI-side path defaults, doc fixes

## 0.3.1

### Patch Changes

- Fixed env variable names

## 0.3.0

### Minor Changes

- Improved CLI
- Add host-side `openclaw-test env build|up|down` and `openclaw-test qa` subcommands. The CLI auto-derives `QA_PROJECT_DIR`, `QA_RUNNER_PACKAGE_DIR`, `CLAW_UID`, `CLAW_GID`, and resolves relative paths from `.env.local` against the consumer's qa dir. All other path env vars default to subdirs of `QA_PROJECT_DIR`. Consumer `package.json` scripts collapse to one-liners.

  Breaking: `bin/qa.mjs` removed. Migrate scripts to `openclaw-test env build|up|down` / `openclaw-test qa`. Move project-specific paths from inline env preludes into `.env.local`.

## 0.2.2

### Patch Changes

- Fixed configuration
- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.2.2
  - @alignfirst/openclaw-discord-mock@0.2.2
  - @alignfirst/openclaw-slack-mock@0.2.2

## 0.2.1

### Patch Changes

- Hardened openclaw qa toolkit
- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.2.1
  - @alignfirst/openclaw-discord-mock@0.2.1
  - @alignfirst/openclaw-slack-mock@0.2.1

## 0.2.0

### Minor Changes

- Initial version

### Patch Changes

- Updated dependencies
  - @alignfirst/openclaw-channel-mock-core@0.2.0
  - @alignfirst/openclaw-discord-mock@0.2.0
  - @alignfirst/openclaw-slack-mock@0.2.0
