---
title: OpenClaw Context Engineering
summary: What OpenClaw loads into a turn, how it routes and delivers messages, and how to see what the model receives.
read_when:
  - editing a workspace file or a guide of the OpenClaw assistant
  - debugging what an OpenClaw turn received or delivered
---

# OpenClaw Context Engineering

OpenClaw is an external system. This document holds the facts of it that the AlignFirst Assistant relies on. They hold for OpenClaw 2026.12.12, the harness pin, unless a section names another release. The paths are relative to the root of the OpenClaw sources: check a claim in the clone of [Upgrading OpenClaw](./upgrading-openclaw.md#refresh-the-read-only-clone), at the right tag.

## What a turn loads

OpenClaw injects the top-level bootstrap files of the configured agent workspace into the system prompt. The harness and the seed set it to `~/.openclaw/workspace/` and keep the default `agents.defaults.contextInjection: "always"`, which injects the files on every turn. `continuation-skip` skips them on eligible continuation turns, and `never` disables it. A session rooted in another folder, such as a managed worktree, also gets its `AGENTS.md`; a working-directory override alone does not.

`AGENTS.md` is required. `WORKSPACE_BOOTSTRAP_FILENAMES` (`src/agents/workspace-bootstrap-policy.ts`) lists the optional ones, such as `SOUL.md`, `IDENTITY.md` and `USER.md`. A file of a subdirectory is never injected, and a Markdown link to it is only a hint. The `bootstrap-extra-files` hook can force-load another file, but only under a recognized bootstrap name.

Some sessions get a subset (`filterBootstrapFilesForSession` in `src/agents/workspace.ts`). A spawned subagent receives only `AGENTS.md`, and a cron session `AGENTS.md`, `SOUL.md`, `IDENTITY.md` and `USER.md`. Subagent, cron, group and channel sessions drop the root `MEMORY.md`.

Every turn pays for the bootstrap files. The workspace `AGENTS.md` therefore stays a thin pointer to the guides, which the assistant reads on demand.

### Character budgets

`agents.defaults.bootstrapMaxChars` caps a bootstrap file at 20,000 characters, and `USER.md` at 4,000. `agents.defaults.bootstrapTotalMaxChars` caps the total at 60,000. A file over budget is truncated with a marker (`src/agents/embedded-agent-helpers/bootstrap.ts`, `bootstrap-limits.ts`).

OpenClaw also truncates a tool result past a size derived from the model's context budget. The working-session guide comes back whole from a budget of 200K tokens.

## Surfaces, sessions, subagents

| Term | Meaning |
| --- | --- |
| Surface | The chat container the user sees: a Slack or Discord channel, thread or DM, or an app conversation. |
| Session | OpenClaw's state for one agent on one surface: transcript, bootstrap, prompt cache. The unit of inbound routing. |
| Subagent | A session that another session spawned with `sessions_spawn`. Its key starts with `agent:main:subagent:`. |

### Inbound routing

One surface maps to one session at a time, and two sessions share no state. A message pasted in a channel and in a thread gets two cold answers. A channel message goes to the channel session. A thread message goes to the thread's canonical session, unless a subagent binding owns the thread.

A Discord thread is a channel route of its own: its key, `agent:main:discord:channel:<threadId>`, looks like a channel session's. A Slack thread key carries a suffix: `agent:main:slack:channel:<C…>:thread:<ts>`. A session stores its last delivery route in `SessionEntry.delivery`.

A bot's own posts never become inbound events, so a bot cannot start a session by posting into a surface. The [plugin](./openclaw-plugin.md) exists for that reason.

### Outbound delivery

A channel, DM or thread session streams its model text to its own surface, so a plain reply needs no tool. To post elsewhere, open a thread, attach a file or react, the session calls the `message` tool with explicit targets.

A hidden subagent defaults to an explicit message target and loses the `message` tool (`src/agents/agent-tools.policy.ts`). Its parent receives a completion announcement and relays the result, so the thread shows no intermediate post. The parent's reply follows the child's binding: a channel session whose subagent was spawned with `thread: true` posts its reply into the thread. A subagent spawned with `visible: true` is interactive and follows the configured tool policy.

The AlignFirst Assistant uses no subagent. The channel session posts a starter into a thread, and the plugin starts the thread's regular session. The two sessions are siblings, each owning its surface, and the thread shows every report.

### Auto-stream delivers turn finals only on Anthropic (the commentary phase)

Auto-streaming does not post every text the model writes. With an Anthropic model, text followed by a tool call in the same run is tagged `phase: "commentary"`. OpenClaw withholds commentary from durable replies by design (`src/agents/embedded-agent-subscribe.handlers.messages.update.ts`). The channel plugin never receives these texts, so no plugin can recover them. The harness observed it by diffing a trajectory against the bus.

- A session's durable posts are its turn finals, the unphased text that ends a run, plus its explicit `message` posts. A setup turn that narrates, runs tools and ends on a status line posts only the status line. An instruction to "post" a mid-turn signal yields text that reaches the transcript and never the surface.
- The native plugins keep this behavior. Discord forwards commentary only as ephemeral previews of its draft-preview progress mode, and Slack never forwards it.
- The verbose lane (`agents.defaults.verboseDefault: "on"`, or `/verbose on`) posts each commentary item as a `💬` progress message, with a `🛠️` summary per tool call (`src/auto-reply/reply/dispatch-from-config.commentary.ts`).
- `openai-completions` providers emit unphased text, so their mid-turn text streams. Neither a scenario wait nor a playbook promise may depend on mid-turn posts, or on their absence.

## Thread history

Automatic thread history differs by surface. Slack seeds a new thread session with up to `thread.initialHistoryLimit` messages. Discord fetches a recent window of the thread (`channels.discord.historyLimit`), and excludes the bot's own posts, the starter among them. The source is the channel pages of the OpenClaw documentation, `docs/channels/*/threads-and-sessions.md`.

The playbook relies on no automatic history: the thread session reads the starter and the human replies with `message` `action: "read"`.

### External-plugin reads require a channel-turn capability

OpenClaw checks the conversation and the account before an external plugin can read messages (`src/channels/plugins/message-action-dispatch.ts`). A channel reply run carries the capability. A session event lacks it (`mintReplyMessageActionTurnCapability` in `src/auto-reply/reply/agent-runner-utils.ts`). The plugin's reply runs mint it without a sender ID, so a takeover turn reads the thread as a human turn does.

The bundled Slack and Discord plugins set `providerOwnedReadGates: true` and apply their own read policies, which the mocks cannot test.

## Background completion turns

A background coding run can start two ordinary turns in the delegating session:

| Wake | Source |
| --- | --- |
| Chained event | `openclaw system event --mode now`, which `code.md` chains after `alignfirst code`. The command returns once the gateway queues the turn behind the current work (`src/gateway/server-methods/cron-wake.ts`). |
| Native notice | When the background `exec` exits, OpenClaw queues an exec completion event with the outcome and the output (`src/agents/bash-tools.exec-notify.ts`). Its prompt asks for `NO_REPLY` when the user needs no update. |

In probes on both channel mocks, the chained event arrived first. The delegation guide acts on either wake, and ends on `HEARTBEAT_OK` when it already reported the outcome.

OpenClaw rejects `agents.defaults.heartbeat`. A fresh deployment has one disabled `Proactive check` automation, and the harness has none. [Inspect a running gateway](./upgrading-openclaw.md#inspect-a-running-gateway) covers a migrated heartbeat.

## Silent replies

`resolveSourceReplyExpectation` (`src/auto-reply/reply/source-reply-delivery-mode.ts`) decides whether a turn requires a reply. A scheduled turn and a native exec completion may end silently.

A group or channel turn requires a reply by default: `silentReply.group` defaults to `"disallow"` (`src/shared/silent-reply-policy.ts`). The harness, the deterministic fixture and the seed set `agents.defaults.silentReply.group: "allow"`, so such a turn may end silently unless someone mentions the bot. Direct and internal conversations have no configurable policy.

An explicit `NO_REPLY` silences even a required reply (`shouldTreatEmptyAssistantReplyAsSilent` in `incomplete-turn-recovery.ts`). An empty answer instead triggers the isolated finalizer, which posts in the thread (`settled-turn-finalization.ts`). The deterministic suite checks a quiet takeover with `HEARTBEAT_OK`, and both tokens on a Slack exec completion. The playbook keeps `HEARTBEAT_OK` because older hosts could finalize on `NO_REPLY`.

Delivering the source reply ends the turn by default, in any reply mode (`resolveMessageToolSourceReplyFinal`, `installMessageToolTerminalHook`). Slack counts a threaded `send` as the source reply when its `threadId` is the triggering timestamp. Discord adopts the thread opened on the triggering message, and counts only a `thread-reply` into it (`sourceReplyRoute: "current-source"`). The starter therefore sets `final: false`, so that the channel turn can call `thread_handoff start` before it ends on `NO_REPLY`. The Discord facts rest on the mock, which reproduces native adoption and tagging ([Channel plugin internals](./openclaw-test-architecture.md#channel-plugin-internals)).

## Configuration the playbook needs

The `coding` tool profile omits `message`, `browser` and the optional `thread_handoff`, and `tools.alsoAllow` adds them back (`src/agents/agent-tools.policy.ts`). Without `message`, a channel session falls back to the Discord REST API through `exec` and `curl`. Thread routing still works, but the call loses transcript persistence, secret redaction, rate-limit retries and the tool-result pipeline.

The harness and the seed also turn off Tool Search and Code Mode, which could hide a playbook tool. They turn off the background features that spend tokens on their own, too. The seed comments each setting (`base/infra/openclaw/seed/common.sh` in the template of the setup skill), and the harness `openclaw.json` carries the same. OpenClaw rejects `skills.workshop`: the plugin allowlist excludes `skill-workshop`, and the `skillWorkshopPlugin` migration marker keeps Doctor from adding it back.

## Debugging: see what the model actually receives

A transcript records only part of the prompt. Environment variables of the gateway capture the rest. Set them in a drop-in such as `openclaw-gateway.service.d/debug.conf` for a `systemd --user` gateway. In the harness, only `OPENCLAW_RAW_STREAM` passes from `.env.local` to the gateway: add any other variable to the `environment` of the `gateway` service in `openclaw-assistant-tests/docker-compose.yml`.

| Variable | Captures | Output |
| --- | --- | --- |
| `OPENCLAW_ANTHROPIC_PAYLOAD_LOG=1` | The full Anthropic request and response of each turn: system prompt, tools, messages, model output. The most useful single flag. | `~/.openclaw/logs/anthropic-payload.jsonl` |
| `OPENCLAW_RAW_STREAM=1` | The raw event stream of the runtime. `OPENCLAW_RAW_STREAM_PATH` overrides the path. | `~/.openclaw/logs/raw-stream.jsonl` |
| `OPENCLAW_CACHE_TRACE=1`, with `OPENCLAW_CACHE_TRACE_SYSTEM=1` and `OPENCLAW_CACHE_TRACE_PROMPT=1` | The breakpoints and reuse of the Anthropic prompt cache, to check that the bootstrap files land in a cached prefix. | `~/.openclaw/logs/cache-trace.jsonl` |
| `OPENCLAW_DEBUG_MODEL_PAYLOAD=tools\|summary\|full-redacted` | A summary of each model call, lighter than the payload log. | stderr, or the journal |

OpenClaw captures trajectories by default, and `OPENCLAW_TRAJECTORY=0` disables them. `openclaw sessions export-trajectory --session-key <key>` exports one. Its diagnostic limit of about 64 nodes can replace most messages of `model.completed` with `"[Truncated]"`. The harness therefore reads the session transcripts ([Results](./openclaw-test-architecture.md#results)). Both live in `~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`. In `trajectory_runtime_events`, decompress `event_payload` with Brotli when `event_codec` is `br`, and read `event_json` otherwise.

Disable the variables when done: their files grow with every turn.
