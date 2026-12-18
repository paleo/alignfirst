---
title: AlignFirst Service OpenClaw Plugin
summary: Why the plugin exists, the principles that bound it, and the approaches it rejected.
read_when:
  - changing how a working thread starts
  - tempted to add a wake, a heartbeat or a completion mechanism to the plugin
---

# AlignFirst Service OpenClaw Plugin

`@alignfirst/service-openclaw-plugin`, plugin ID `alignfirst-service`, is the OpenClaw gateway plugin of the AlignFirst Assistant. Its [README](../../packages/service-openclaw-plugin/README.md) holds the contract, the persistence and the operations. This document holds why the plugin exists and what bounds it.

## The one problem it solves

Project work happens in a Slack or Discord thread. The channel session posts the starter in the thread, then its turn ends. OpenClaw creates a thread session only when a message arrives in the thread, and a bot's own post never counts as one. Without the plugin, the thread stays silent until a human posts there.

The plugin replaces that human nudge, and does nothing else. App conversations need no plugin: the user creates each one and writes its first message.

## Principles

### Reproduce the human nudge

The question is how a message enters a session, not how to run the assistant. The plugin posts one message into the thread session, the way a human would: `Take over this thread.`, from `AlignFirst Service`. The message enters through the inbound path of a human message. The thread session therefore gets a regular channel reply run, with the regular budget, tools and delivery. The human messages that arrive meanwhile queue behind it.

The message is static. It carries no copy of the starter, no routing fields, no handoff ID and no instructions. An instruction in the message that starts a turn would outrank the playbook ([Writing Instructions for OpenClaw](./writing-instructions-for-openclaw.md#the-message-the-model-receives-outranks-the-playbook)). Everything after it belongs to the playbook: the claim, the history read, the wait for a missing value, the delegation. The nudge supplies no value and no approval.

### Leave long commands to OpenClaw

`alignfirst code` runs are long, and so are other commands. OpenClaw owns how a background `exec` completes and how the assistant learns about it. The plugin adds nothing there: no scheduled wake, no method or command that starts a turn after a run, no rule about the native completion notice. The delegation guide uses OpenClaw's own means ([Background completion turns](./openclaw-context-engineering.md#background-completion-turns)).

### Trust only a delivered starter

A handoff starts only from the receipt of a starter that OpenClaw delivered into a thread of the calling session's channel. A thread ID that the model supplies never authorizes a handoff, and the routing comes from the trusted tool context alone.

## What the plugin does

The source lives in `packages/service-openclaw-plugin/src/thread-handoff/`.

| Part | Role | File |
| --- | --- | --- |
| Receipt hook | `after_tool_call` keeps a receipt of each delivered starter. | `receipts.ts` |
| `thread_handoff start` | Matches the receipt, records a pending handoff and dispatches the nudge. | `tool.ts`, `dispatch.ts` |
| `thread_handoff claim` | The thread session claims the handoff before any task effect. `before_tool_call` records the run ID it needs. | `tool.ts`, `run-ids.ts`, `state.ts` |
| Recovery service | Retries a pending nudge, and leaves a parked one to the next human message. | `service.ts` |
| `openclaw thread-handoff` | Inspects and retires the records. | `cli.ts` |

The receipt and the claim read state that another hook captured. OpenClaw evaluates the plugin more than once in a gateway process. A turn takes its tools from the gateway's registration, and runs its tool hooks in its own (`adoptRuntimeToolRegistrations` in OpenClaw's `src/plugins/tool-registry-adoption.ts`). That state therefore lives in process-wide slots (`process-shared.ts`).

### Why the plugin dispatches a reply run itself

The plugin builds the inbound context itself and keeps its own SQLite database, because OpenClaw's other entry points do not serve an external plugin:

- `api.runtime.gateway.request` and `dispatchHookAgentTurn` require a bundled or trusted official plugin (`src/gateway/server-plugins.ts`, `src/plugins/registry-runtime.ts`). A plugin allowlist grants neither.
- `runEmbeddedAgent` returns payloads without delivering them.
- `runCommandFromIngress` runs turns only for the channel of the calling plugin, unless the plugin is bundled or trusted.
- The `agent` gateway method starts no channel reply run: see the rejected approaches.

## Rejected approaches

| Approach | Why it was dropped |
| --- | --- |
| A heartbeat wake, with the starter and the routing in a JSON seed | The scheduler skipped a wake while the assistant was busy, so a thread waited for a human. The 600-second heartbeat budget aborted a takeover in the middle of its setup. The seed's instructions overrode the playbook, and its silence rule failed in a different way with each model. |
| The `agent` gateway method as the nudge | Its turn is no channel reply run. A human message posted during that turn found no run to queue behind, failed OpenClaw's restart-recovery claim and was lost. |
| A plugin method or command, chained onto `alignfirst code`, that starts the completion turn | It put the plugin in charge of a completion path that OpenClaw owns, and every other long command would have needed the same path. |
| Intercepting the native exec-completion turn through the `reply_dispatch` hook | The hook cannot tell from the turn source whether the completion was already reported, and registering it disables OpenClaw's restart recovery. |
