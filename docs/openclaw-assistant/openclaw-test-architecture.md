---
title: OpenClaw Test Harness Architecture
summary: The packages and the stack of the OpenClaw test harness, how it isolates cells, and what its results prove.
read_when:
  - changing the `@alignfirst/openclaw-*` harness packages or a channel mock
  - debugging a scenario that fails at the harness layer
---

# OpenClaw Test Harness Architecture

The harness runs scenarios against an OpenClaw gateway in Docker. It drives the agent through synthetic channels or the apps' surface, mocks the CLIs the agent runs, and records what happened. The README of each package holds its usage; this document holds the model behind it.

| Package | Role |
| --- | --- |
| `@alignfirst/openclaw-test` | The entry point: host CLI (`src/cli.ts`, `src/env-cli.ts`), bus, runner, scenario context (`src/context.ts`), judge, base image and base Compose stack. |
| `@alignfirst/openclaw-channel-mock-core` | The shared channel library: bus client, message actions, plugin factories. |
| `@alignfirst/openclaw-discord-mock`, `@alignfirst/openclaw-slack-mock` | Thin wrappers that register the `discord-mock` and `slack-mock` channels. |
| `@alignfirst/service-openclaw-plugin` | The AlignFirst Assistant's gateway plugin. Only that consumer loads it. |

The AlignFirst consumer is `openclaw-assistant-tests/`: see [Running the OpenClaw Tests](./running-openclaw-tests.md).

## The stack

A worker stack has three Compose services, built from one image.

```mermaid
flowchart LR
  runner -- "inbound, outbound polling" --> bus
  gateway -- "channel mocks" --> bus
  gateway -- "mock-CLI shim (POST :43124)" --> runner
  runner -- "exec RPC (openclaw-test-ipc volume)" --> gateway
```

- **bus** holds conversations, threads, messages and events in memory, behind an HTTP API on port 43123 (`channel-mock-core/src/bus-handler.ts`).
- **gateway** runs OpenClaw with both channel mocks, and the exec watcher in the background.
- **runner** is a one-shot container. Each invocation runs one cell: it sends inbound messages, waits for outbound ones, serves the mocked CLIs, asserts, judges and writes the artifacts.

The package and the consumer share the image and the stack:

| Concern | Package (`openclaw-test`) | Consumer |
| --- | --- | --- |
| Image | `Dockerfile.base`: Node, the `assistant` user, the mock-CLI shim, the exec watcher | `Dockerfile` (template in `templates/`): packages, mock-CLI symlinks, fixtures, reset scripts |
| Compose | `docker-compose.yml`: services, volumes, healthchecks, commands | An overlay that `include:`s it: environment and bind mounts |
| OpenClaw | — | `openclaw.json` |
| Fixtures | The transport, `execInGateway` | The reset script and its data |

OpenClaw refuses to start without `gateway.mode: "local"`, and starts a non-bundled channel only when `plugins.entries.<id>.enabled` is set.

## Isolation

The host CLI expands `model × scenario × channel × iteration` into cells, and dispatches them to K worker stacks (`--parallel`). Each scope has its own isolation:

| Scope | Isolation |
| --- | --- |
| Workers | One Compose project per worker, `<base>-w<i>`. Its named volumes are namespaced, and no service publishes a host port. |
| Cells of a worker | Before each cell, the worker recreates bus and gateway and refreshes its copy of the workspace. `--reuse-stack` skips the recreation while the model stays the same. |
| Tasks of a cell | The `conversationId`, minted per task. A scenario never hard-codes one. |

Recreation, rather than a restart, also drops the container's `/tmp` and the in-process caches that survive a SIGTERM. A worker passes its own inputs on every Compose command. They are the rendered config of the cell's model, its gateway logs directory and its workspace copy under `.workers/`.

A rendered config holds expanded secrets. It lives in a private state directory outside the project, under `$XDG_STATE_HOME/openclaw-test/` (`src/runtime-config.ts`). A later lifecycle command collects the configs that no container on the daemon still mounts, so keep the same `XDG_STATE_HOME` across commands. Two commands must not orchestrate the same Compose project at once.

Each runner writes a cell result (`src/cell-result.ts`). The host reads these files for the matrix summary, and counts a missing or invalid one as a failure.

## Gateway access

Two mechanisms connect the runner and the gateway container.

**Mocked CLIs.** The gateway puts `/opt/openclaw-test/mocks/bin` first on `PATH`, and the consumer links each mocked command there to the shim. The shim posts the call to the runner, the scenario's handler answers (`ctx.mockCli`), and the shim replays its output and exit code. A call with no handler fails the scenario. `Dockerfile.base` overrides `/etc/profile` so that the login shell of OpenClaw's `exec` keeps that `PATH`.

**Exec RPC.** `ctx.execInGateway` is the only way for a scenario to run a command in the gateway container. The runner writes a request file on the shared `openclaw-test-ipc` volume, and the watcher (`exec-watcher.mjs`) runs it and writes the response file (`src/exec-rpc.ts`). The harness uses it too: for fixture resets, the webchat driver, the transcript dump and the gateway log copy.

## Channel plugin internals

Both wrappers register on every gateway and share one bus. A scenario picks its channel with `--channel`, and `accountId` equals the channel ID, which keeps the bus state of each channel apart.

The mocks mirror the native Discord and Slack plugins: thread adoption, source-reply tagging, Slack root routing, target shapes and the results of their actions. Comments beside the mirrored rules name their native sources, and the READMEs describe the resulting behavior. Change a rule only against that native source.

Delivery is the generic kernel's, and that is faithful. Every payload the kernel hands to delivery becomes a bus message. With an Anthropic model, OpenClaw withholds pre-tool narration from every channel, the native plugins included. A "missing" mid-turn post is no defect of the mock (see [Auto-stream delivers turn finals only on Anthropic](./openclaw-context-engineering.md#auto-stream-delivers-turn-finals-only-on-anthropic-the-commentary-phase)). Other providers stream mid-turn text, so outbound counts differ by provider.

Each `openclaw.plugin.json` declares a permissive `channelConfigs` schema only to silence the gateway's missing-metadata warning. The runtime plugin owns the real schema (`buildChannelMockConfigSchema`).

The mocks are [external plugins](./openclaw-context-engineering.md#external-plugin-reads-require-a-channel-turn-capability), so their reads need a channel-turn capability.

## Webchat surface

`webchat` is the surface of the OpenClaw apps. It is a reserved `--channel` ID, included in `all`, and no channel plugin serves it. The driver, `ctx.webchat` (`src/webchat.ts`), runs `openclaw gateway call` in the gateway container through the exec RPC, with the methods the apps use. A reply is read from the session history after the send. The driver records every session key it touched, so the transcript dump covers the app turns. [OpenClaw Context Engineering](./openclaw-context-engineering.md#webchat-surface) holds the gateway facts.

A scenario declares the surfaces it supports; the [package README](../../packages/openclaw-test/README.md#scenarios) states the rule.

## Results

A cell writes its artifacts to `artifacts/<runStamp>/<modelId>-<scenario>-<channel>[-#<NN>][-PASS|-FAIL]/`. The `#<NN>` iteration index appears when `--iterations` exceeds 1. The verdict suffix comes from a rename once the report is written: a directory without it belongs to a cell that is running or crashed.

| File | Content |
| --- | --- |
| `scenario-log.jsonl` | The live log: one entry per action, then patch lines that readers fold by `entrySeq`. It keeps full tool results. |
| `report.json` | The final report, with truncated tool results and the cost. Types: `src/report.ts`. |
| `transcripts.json` | The session transcripts of the conversation. |
| `gateway.log` | The gateway's OpenClaw log. With `--reuse-stack`, it can hold earlier cells. |
| `<runStamp>/cells/<leaf>.json` | The cell result, read by the host. |
| `<runStamp>/cells/<leaf>.log` | The cell's console output, under `--parallel` above 1. |

OpenClaw keeps transcripts in a SQLite store inside the gateway, which dies with each recreation. The runner extracts them through the exec RPC (`src/transcript-dump.ts`). Tool-call assertions, quiescence and cost all read these transcripts (`src/transcript-log.ts`). A conversation spans several sessions: the channel session, a session per thread, and subagent sessions.

## Gateway and completion checks

Two suites check the gateway, with different means:

| Suite | Means | Establishes |
| --- | --- | --- |
| Deterministic (`packages/service-openclaw-plugin/test/integration/`) | The pinned OpenClaw executable, a scripted local provider, the bus, disposable state | Delivery, persistence and restarts |
| Conversation scenarios | A real model in the Docker stack | Whether the model follows the playbook |

A conversation scenario that delegates waits for the chained process to exit and its report to arrive. The thread must then stay unchanged for three seconds with no open turn (`scenarios/_lib/thread-settlement.ts`). [Running the OpenClaw Tests](./running-openclaw-tests.md#deterministic-gateway-suite) gives the command of the deterministic suite.

## What the harness cannot show

- **Native read policies.** Only bundled plugins can use `providerOwnedReadGates`, so the mocks cannot predict whether Slack or Discord allows a read during session events or `agent` turns.
- **Behavior only the mock has.** A plugin that relies on a mock behavior absent from the native plugin passes the suite and fails in production. Check every target shape and routing rule against the native plugin source.
- **Native completion.** Only a real background command that exits shows OpenClaw's completion notice. A `system event` starts a separate turn with a different prompt.
- **A model's behavior, in the deterministic suite.** Its scripted provider establishes delivery and persistence paths only.
- **Silent turns.** The harness waits for the turn to end before checking for duplicate replies. Read the final token in the saved transcript.
- **A gateway restart inside a cell.** Persistence across a restart belongs to the deterministic suite.
- **Attachment-only app replies.** The webchat driver reads text blocks, so a reply with only an image is invisible to it.
- **The `browser` tool.** The image has no Chromium.
- **The agent cost.** No provider in `openclaw.json` carries pricing, so the agent cost reads `$0`. Only the judge cost is real, once its prices are set.
- **Long coding runs.** A mocked coding run lasts 30 seconds, a real one minutes. A foreground run under a 60-second timeout passes against the mock, where a real agent's run would be killed.

## Harness defect or product defect

Fix the harness races first, then rerun. A product conclusion drawn while a harness race is open is worthless.

Assertions that pass for the wrong reason recur. Examples are a one-shot fault consumed by another outbound, a hard-coded bus URL, or a sweep that reads one page of events. When an assertion turns green after a change, ask what it would take to make it red.

Never make a test pass by adding a mechanical kickoff message, suppressing a failure, removing an assertion or substituting another session model. A mechanism failure found while working on the harness belongs to the plugin: report it rather than patch around it.
