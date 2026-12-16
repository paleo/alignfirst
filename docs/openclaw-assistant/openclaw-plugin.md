---
title: AlignFirst Service OpenClaw Plugin
summary: What the plugin is for, the principles that bound its design, and the approaches tried and dropped.
read_when:
  - changing how a working thread gets started
  - tempted to add a wake, a heartbeat hook or a completion mechanism to the plugin
  - deciding what the bot may promise in a channel or a thread
  - wondering why an OpenClaw entry point is not used
---

# AlignFirst Service OpenClaw Plugin

`@alignfirst/service-openclaw-plugin` (plugin ID `alignfirst-service`) is the OpenClaw gateway plugin of the AlignFirst Assistant for OpenClaw. This document states what it is for and the principles that bound its design. The [package README](../../packages/service-openclaw-plugin/README.md) holds the contract and the operations; [`openclaw-assistant.md`](./openclaw-assistant.md) maps the product.

## The one problem it solves

Project work happens in a Slack or Discord thread. The channel session opens the thread and posts the starter, then its turn ends. OpenClaw creates a thread session only when a message arrives in the thread, so the fresh thread stays silent until someone posts there. Without the plugin, a human has to post a message in the thread to start it.

The plugin replaces that human nudge. It does nothing else. App conversations start without it: the user creates each one and writes its first message.

## Principles

### Reproduce the human nudge, with a simple static message

The plugin posts one message into the thread session, the way a human would: `Take over this thread.`, from `AlignFirst Service`. The body is static. It carries no copy of the starter, no routing fields, no handoff ID, no instructions.

The message enters OpenClaw through the same inbound path as a human message. The thread session therefore gets a regular turn: the regular agent budget, the regular tools, the regular delivery to its thread.

Everything that follows belongs to the playbook: the claim, the thread-history read, the wait for a value the starter asked for, the delegation. The nudge supplies no missing value and no approval.

### No heartbeat wake

The plugin starts a channel reply run. Neither takeover nor background command completion requires a scheduled job.

### No hack around OpenClaw's handling of long commands

`alignfirst code` runs are long, and other commands are long too. OpenClaw owns how a background `exec` completes and how the assistant learns about it. The plugin adds nothing there: no gateway method to start a turn after a command, no command to chain onto a run, no rule about the native completion notice. The delegation guide uses OpenClaw's own means for that, and the plugin stays out of it.

### Say only what is true

The channel session posts only the starter. It may still need input, so the starter makes no claim that work has begun. In a DM, where the plugin cannot start a thread, the bot says so instead of promising an activation. A completion report relays what the coding agent claims and what the bot verified; it does not call the work done.

## What the plugin does

- It observes successful native `message` actions (`after_tool_call`) and keeps a delivery receipt as evidence that a starter reached a thread. On Slack, the receipt is the threaded `send`. On Discord, it is the starter `thread-reply` into a thread the session created with an anchored `thread-create`. A receipt never triggers anything: an arbitrary thread ID from the model cannot authorize a handoff.
- `thread_handoff start` matches the receipt, records a pending handoff in its SQLite database and posts the nudge on the canonical thread session. A repeated `start` for the same thread returns `alreadyStarted`.
- `thread_handoff claim`, called by the thread session before any task effect, marks the handoff claimed. A repeated claim by the same run returns `claimed` again; another run gets `alreadyClaimed`.
- A recovery scan retries a pending nudge after a gateway restart, at most ten times. A record still pending after that stays claimable by the next human message in the thread.
- `openclaw thread-handoff list | receipts | retire` inspect and maintain the records.

On 2026.12.12, the deterministic suite runs a background `exec` on both channel mocks. It checks the trusted tool context and verifies that the native completion turn claims and reports in the original thread. [Separate probes](./openclaw-context-engineering.md#background-completion-turns) also tested the chained system event.

Slack omits `nativeChannelId` and sets `deliveryContext.to` to `channel:<id>`. The plugin accepts an older bare destination only if the surface, agent, channel, parent, thread suffix and supplied account fields agree. It derives routing from trusted context alone.

The receipt and the claim depend on per-session state captured on one side and read on the other: the tool factory captures the session's channel context, and `before_tool_call` remembers the run ID. Since 2026.9.8, a gateway process evaluates the plugin twice. A turn takes its tools from the gateway's registration (`adoptRuntimeToolRegistrations` in `src/plugins/tool-registry-adoption.ts`) and runs its tool hooks in its own. That state therefore lives in process-wide slots (`process-shared.ts`); a per-registration cache dropped every receipt and failed each `start` with `unverifiedThreadDelivery`.

`thread_handoff` is an agent tool the plugin registers itself, marked optional, so a deployment allows it explicitly. The `openclaw thread-handoff` subcommands are plugin CLI registrations. OpenClaw ships neither.

## How the channel turn ends silently

Set `final: false` on the starter so OpenClaw keeps the channel turn open for `thread_handoff start`. After the handoff, end with `NO_REPLY`.

The deterministic gateway suite checks these cases on 2026.12.12:

- **Slack.** A `send` with the triggering timestamp as `threadId` counts as the source reply. Omitting `final: false` ends the turn before handoff.
- **Discord.** An anchored `thread-create` without content adopts the thread. A `thread-reply` delivers the starter as the only post.
- **Discord control.** A starter in `thread-create` does not count as a source reply. `NO_REPLY` still ends the turn silently. An empty answer triggers the isolated finalizer, which posts in the adopted thread.

The Discord facts rest on the mock, which reproduces native adoption and tagging (see [OpenClaw Test Harness Architecture](./openclaw-test-architecture.md#channel-plugin-internals)); the classification and the finalizer are OpenClaw's own.

## How the nudge enters OpenClaw

The handoff service calls `runtime.channel.inbound.dispatchReply` in a separate asynchronous context so the reply run can outlive the tool turn. The plugin sets `SenderName: "AlignFirst Service"` and `WasMentioned: false`. It omits the sender ID, disables command interpretation and assigns a distinct `MessageSid` to each attempt.

Core delivers the final text through the adapter's `durable` option. The plugin disables block streaming because OpenClaw 2026.9.5 and 2026.10.5 marked some replies as streamed without posting them.

The nudge is a group message without a mention. `agents.defaults.silentReply.group: "allow"` lets the playbook end a quiet takeover with `HEARTBEAT_OK` on both surfaces. See [Silent replies](./openclaw-context-engineering.md#silent-replies) for the `NO_REPLY` probes. Human messages queue behind the takeover turn.

After an unclean restart, OpenClaw can reject a recovery nudge while it prepares the agent database. The rejected attempt counts toward the retry limit. The 2026.12.12 restart test saw the next attempt succeed. If core also replays the original turn, the idempotent claim prevents duplicate work.

The plugin owns its SQLite database and builds the inbound context itself. On 2026.10.5, `api.runtime.gateway.request` still requires bundled or verified-official trust (`src/gateway/server-plugins.ts`), and `dispatchHookAgentTurn` has the same trust boundary (`src/plugins/registry-runtime.ts`). An ordinary allowlist grants neither. `runEmbeddedAgent` returns payloads without delivering them; `runCommandFromIngress` requires channel ingress with an authenticated sender. A bot's own post never becomes an inbound event.

The earlier `openKeyedStore()` trust restriction is historical. The reviewed tag exposes plugin-scoped non-core namespaces through `src/plugin-state/plugin-state-store.ts`, with lifecycle checks in `registry-runtime.ts`. This does not require migrating the existing durable SQLite handoff store or changing its recovery contract.

## Tried and dropped

**Stall detection and keepalive plugin.** A first investigation of ten production stalls on OpenClaw 2026.7.x designed wake detectors and recovery messages. Dropped: the stalls stopped after the upgrade, and the thread-start problem had its own cause.

**Heartbeat wake with a JSON seed** (plugin 0.2.0). `start` queued a replaceable system event carrying the starter and routing in a JSON block, then requested an immediate heartbeat. Three production causes on 2026-09-10 retired it. The scheduler skipped wakes while the assistant was busy. Two review requests thirty seconds apart left one thread waiting for a human message. The heartbeat budget of 600 seconds aborted a takeover turn mid-setup after the model had polled the background run fifty-five times. And a second `claim` during setup returned `alreadyClaimed`, which the seed read as a duplicate wake, so the turn ended silently without launching anything. The seed text itself needed four wordings of its silence rule, each failing a different way with a different model.

**The `agent` gateway method as the nudge.** The turn it starts is not a channel reply run. A human message posted in the thread during that turn found no run to queue behind, failed OpenClaw's restart-recovery claim and was lost, with zero occurrences of the human text in the transcript across five model runs. The reply-run dispatch above replaced it. The recorded post-mortem: the search had framed the problem as running the assistant, when the question was how a message enters a session. The user's frame, replace the human's nudge, was the correct one.

**A plugin gateway method to start the turn after `alcode`** (branch `80/fix-plugin`, removed before merge). The delegation guide chained `openclaw thread-handoff wake --session-key … --message …` onto every run, blocking until the completion turn ended, and the playbook gained rules to answer OpenClaw's own completion notice with `HEARTBEAT_OK`. Dropped by the principle above: it put the plugin in charge of a completion path OpenClaw already owns, and the same path would be needed for every other long command. The evidence recorded against the stock chained `openclaw system event --mode now` is thin: three missing exec-exit wakes among ten stalls on 2026.7.x, whose cooldown explanation was never confirmed, and the 600-second budget, observed on a takeover turn rather than on a completion turn.

**Intercepting the native exec-completion heartbeat** through the `reply_dispatch` hook. Investigated on the same branch and not implemented: the hook cannot tell from the turn source alone whether the completion was already reported, and registering it disables OpenClaw's restart recovery.

## Open observations

- With `claude-sonnet-5`, the bot ran ninety-six `alcode` executions in one test day in the foreground with a 60-second timeout, ignoring the background rule. Terra ran none. The 30-second mock run hides the harm a real coding agent would suffer.
- Terra chains one background run per completion step (code, log review, tests, push), so the user sees several intermediate acknowledgements. A product question, not a defect.
- A `⚠️ Message blocked` host notice appeared twice in Slack threads after a silent takeover turn. Its text is in neither the OpenClaw sources nor the build.
- The fresh-session lobster reaction lands immediately after the history read. The first visible thread post still arrives 1.5 to 2.5 minutes after the starter, at the end of the setup turn.
