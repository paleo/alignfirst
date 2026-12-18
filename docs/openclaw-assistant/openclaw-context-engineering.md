# OpenClaw Context Engineering

The bootstrap, reply and policy details below refer to OpenClaw `v2026.12.12` unless noted. Check the sources in the read-only clone at `.local/openclaw/`.

When you actually edit a workspace file, also read [`writing-instructions-for-openclaw.md`](./writing-instructions-for-openclaw.md) — heuristics from past test regressions.

## Workspace bootstrap files (auto-loaded each turn)

These top-level files under `~/.openclaw/workspace/` are read on every turn and injected into the system prompt:

- `AGENTS.md` — operating instructions (required)
- `SOUL.md`, `IDENTITY.md`, `USER.md` — persona / context (optional)
- `MEMORY.md` — curated long-term memory (optional)
- `BOOTSTRAP.md` — first-run ritual (optional)

`WORKSPACE_BOOTSTRAP_FILENAMES` in `src/agents/workspace-bootstrap-policy.ts` lists the files. `src/agents/workspace-file-read.ts` enforces workspace access rules. The harness mounts the workspace and guide templates, so edits take effect without rebuilding.

## Subagent sessions get a filtered subset

A spawned session (e.g. `sessions_spawn` with `context: "isolated"`) receives only `AGENTS.md`; every other bootstrap file is stripped. Cron sessions receive `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, and `USER.md`. Subagent, cron, group, and channel sessions additionally drop the root `MEMORY.md` for privacy. Filter: `filterBootstrapFilesForSession()` in the same file.

`TOOLS.md` is retired. OpenClaw 2026.8+ neither loads nor recreates it, so AlignFirst workspaces no longer ship the former zero-byte placeholder; tool and environment instructions live in `AGENTS.md`. `openclaw doctor` warns while a leftover file exists, and `--fix` archives it, merging custom content into `AGENTS.md`.

## Nested files are not auto-loaded

Anything under `workspace/` subdirectories is **not** auto-injected. The agent must read it on demand via a tool. Markdown links from a bootstrap file (`[file-name.md](docs/file-name.md)`) are hints, not pre-expanded.

To force-load extra files into the prompt, configure the `bootstrap-extra-files` hook in `openclaw.json`. Caveat: the file basename must be one of the recognized bootstrap names (`AGENTS.md`, `SOUL.md`, …) — you can't smuggle arbitrary content this way.

This is the mechanism the playbook relies on: `AGENTS.md` is a thin pointer that, on each user message, including the static `Take over this thread.` message from AlignFirst Service, makes the first action an `exec` of `alignfirst assistant guide` (the entry guide); the entry guide in turn sends the session to the surface-specific procedure (`alignfirst assistant guide --channel <surface> working-session` or `alignfirst assistant guide --channel <surface> channel-handling`), which prints the surface's playbook first. The playbook sits outside every skill catalog, so neither the assistant nor a coding agent sees it listed. None of those guides is auto-loaded — they cost tokens only when a turn actually needs them. Whichever guide the assistant reads _first_ sets the turn's frame — which is why the entry guide is purely procedural. A working session reads the delegation manual (`alignfirst assistant guide code`) on its first turn, after the procedural core: before Step 2, and in a thread after the claim.

## Character budgets

Defaults in `src/agents/embedded-agent-helpers/bootstrap.ts` and `bootstrap-limits.ts`:

- `agents.defaults.bootstrapMaxChars`: 20,000 characters per file; `USER.md` is capped at 4,000
- `agents.defaults.bootstrapTotalMaxChars`: 60,000 characters total

Over-budget files are truncated with a marker. Keep workspace files under these limits.

OpenClaw also truncates a tool result past a size derived from the model's context budget. The working-session guide comes back whole from a budget of 200K tokens.

## Background completion turns

OpenClaw 2026.12.12 rejects `agents.defaults.heartbeat`. A fresh deployment has one disabled `Proactive check` automation. The harness has none. Doctor preserves the enabled state of an old heartbeat, so disable or remove the migrated job during an upgrade.

A background coding run can trigger two ordinary turns in the same session:

- **Chained event.** The delegation guide runs `openclaw system event --mode now --session-key <key>` after `alignfirst code`. The CLI returns when the gateway queues the turn behind existing work (`src/gateway/server-methods/cron-wake.ts`).
- **Native notice.** When the background `exec` exits, OpenClaw sends `[OpenClaw exec completion]` with the process ID, outcome and output. It requests `NO_REPLY` if the user needs no update (`src/agents/bash-tools.exec-notify.ts`).

In probes on both channel mocks, the chained event arrived first. The playbook handles either wake without polling `process`. It replies `HEARTBEAT_OK` if it already reported the outcome. On older hosts it also checks pending runs on a bare heartbeat.

The deterministic suite runs a background command without a chained event on both mocks. On Slack it checks that both `HEARTBEAT_OK` and `NO_REPLY` end the native turn silently. Inspect provider requests for the full prompt. See [harness checks](./openclaw-test-architecture.md#gateway-and-completion-checks) for the separate scenario criteria.

Look up the run by session file, ticket (including `side-N`) or session key. `alignfirst code status --no-ticket` searches the shared `.plans/_sessions/` directory and can select another thread's run.

## Silent replies

`resolveSourceReplyExpectation` in `src/auto-reply/reply/source-reply-delivery-mode.ts` decides whether a turn requires a reply. Scheduled turns and native exec completions can be silent.

The harness, deterministic fixture and seed set `silentReply.group: "allow"` for channels with `requireMention: false`. Group and channel turns can then end silently unless someone explicitly mentions the bot. The group default is `"disallow"`. Direct and internal conversations have no configurable policy (`src/shared/silent-reply-policy.ts`).

On 2026.12.12, an explicit `NO_REPLY` can silence even a required reply (`shouldTreatEmptyAssistantReplyAsSilent` in `incomplete-turn-recovery.ts`). In the Discord control, an empty answer instead triggered the isolated finalizer, which posted in the adopted thread (`settled-turn-finalization.ts`).

The suite checks quiet takeovers with `HEARTBEAT_OK`. Separate probes also found `NO_REPLY` silent on 2026.12.12. The playbook keeps `HEARTBEAT_OK` because older hosts could finalize on `NO_REPLY`.

Slack counts a threaded `send` as the source reply when `threadId` matches the triggering timestamp. Discord adopts the thread opened on the triggering message. It tags only `thread-reply` as `sourceReplyRoute: "current-source"` there.

By default, delivering the source reply can end the turn in any reply mode (`resolveMessageToolSourceReplyFinal` and `installMessageToolTerminalHook`). Set `final: false` on the starter so the model can call `thread_handoff start` before ending on `NO_REPLY`.

## Webchat surface

The Control UI, the desktop apps and the mobile apps are clients of one gateway surface, `webchat`. The facts below were probed on the harness gateway at 2026.10.5 with Terra (side-20, 2026-10-24), through the gateway methods the apps use. Raw captures are under `.local/side-20/F4/`.

### Facts

- **Turn metadata.** A human turn carries `channel`, `provider` and `surface` `webchat`, `chat_type: "direct"`, and no `chat_id`, `topic_id` or `conversation_label`. `session_status` reports `Route context` with `channel: "webchat"` and `to: <session key>`. The transcript stores no inbound metadata: the user message records only `provenance.kind: "external_user"` and the `gateway-client` transport.
- **Session keys.** Home is `agent:<agentId>:main`. `sessions.create` returns `agent:<agentId>:dashboard:<uuid>`, with `parentSessionKey: "agent:main:main"` on the entry.
- **Chained wake.** A background `exec` of `sleep 5; openclaw system event --text <text> --mode now --session-key <KEY>` wakes the conversation, and the reply lands in its transcript. The command prints `ok`, so OpenClaw's native exec completion runs first: a user message `Exec completed (<id>, code 0) :: ok` with `provenance.kind: "internal_system"`. The system event then runs as a heartbeat turn: user message `[OpenClaw heartbeat poll]`, event text in the runtime context as `System: [<time>] <text>`. That turn waits until the session is idle; in the probe it started 12 seconds after the command exited, 1 second after the completion turn ended. Its prompt ends with `If nothing needs attention, reply NO_REPLY.`
- **Silent completion turns.** Read from the 2026.10.5 sources, not probed. Both completion turns run through the heartbeat runner, so their reply is optional, and `NO_REPLY` and `HEARTBEAT_OK` both end them silently. `classifyHeartbeatAgentOutcome` (`src/infra/heartbeat-delivery-normalization.ts`) treats either as an acknowledgement. The live chat strips `HEARTBEAT_OK` from a heartbeat run (`src/gateway/server-chat-heartbeat.ts`) and `NO_REPLY` from any run (`src/gateway/control-reply-text.ts`). `chat.history` hides a tool-free assistant message that is either token alone, or `HEARTBEAT_OK` with at most 300 characters of other text (`isHeartbeatOkResponse`). The app guides end an idle completion turn on `HEARTBEAT_OK`, as the thread guides do.
- **Working directory.** A conversation created with `cwd` and `worktree: true` gets `entry.sessionRoot` and `entry.spawnedCwd` set to the checkout, `<stateDir>/worktrees/<fingerprint>/<name>`, on branch `openclaw/<name>` from the freshly fetched `origin/main`. A conversation without `cwd` runs `exec` in `~/.openclaw/workspace`.
- **Not rerun live.** The `exec` environment (`OPENCLAW_CHANNEL_CONTEXT`, no session key), the bootstrap load in a worktree conversation, the creator-only rename through the `sessions` tool, the `message` tool on `webchat`, and the required reply on a direct turn. Between 2026.10.2 and 2026.10.5, `source-reply-delivery-mode.ts` and `silent-reply-policy.ts` changed by refactoring only.

### Gateway contract

The harness runs `openclaw gateway call <method> --params '<json>' --json` inside the gateway container. A `cwd` outside the agent workspaces requires `operator.admin`; the CLI's first attempt fails `FORBIDDEN` in the gateway log, then the call succeeds with that scope.

- **`sessions.create`** — params `label?`, `cwd?` (absolute gateway path), `worktree?`, `worktreeName?` (`^[a-z0-9][a-z0-9-]{0,63}$`), `worktreeBaseRef?`, `message?`. Without `message`, it returns after the worktree is ready (about 1.2 seconds on the fixture). Response: `ok`, `key`, `sessionId`, `entry`, `runStarted`, `publicRead`, `resolved: { modelProvider, model }`, and `worktree: { id, path, branch }` when one was created. `entry.worktree` is `{ id, branch, repoRoot, canonicalWorkspaceDir }`; the checkout path is in the top-level `worktree.path` and in `entry.sessionRoot`.
- **`chat.send`** — params `sessionKey`, `message`, `idempotencyKey` (required), `timeoutMs?`. It returns at run start: `{ runId, status: "started", messageSeq? }`, with `runId` equal to the idempotency key.
- **`chat.history`** — params `sessionKey`, `limit?`. Response: `sessionKey`, `sessionId`, `messages`, `activity`, `hasMore`, `totalMessages`, `pendingInputs`, `deltaCursor`, `defaults`, `sessionInfo`, and `inFlightRun` while a run is active; `sessionInfo.status` is `running` or `done`. A message has `role` (`user`, `assistant`, `toolResult`, `system`), `content`, `timestamp` (epoch milliseconds) and `__openclaw.seq`. User content is a string. Assistant content is an array of `thinking`, `toolCall`, `text` and `image` blocks, and an assistant message carries `__openclaw.runId` and `stopReason` (`toolUse` or `stop`). History hides the heartbeat poll message, so `runId` delimits turns.
- **Attachments.** A final reply's `MEDIA:<path>` line leaves the text and becomes an `image` block: `{ type, artifactId, url, openUrl, alt, mimeType, width, height, sizeBytes }`, with `url` under `/api/chat/media/outgoing/<session key>/…`. The transcript keeps the text in `content`, the path in `openclawDelivery.mediaUrls` and the image block in `openclawDisplayContent`. Paths in the agent workspace and in a project's `.local` both attached.
- **`sessions.reset`** — params `key`, `expectedSessionId?`, `reason?`. It resets in place: the `sessionId` stays, and history restarts with a `system` message `Reset` (`__openclaw.kind: "reset"`).
- **Archive** — `sessions.patch` with `{ key, archived: true, expectedSessionId }`; without `expectedSessionId` it fails `INVALID_REQUEST`. The entry gains `archivedAt` and `archiveReason: "manual"`. The response returns before the background cleanup of the checkout.

### Managed-worktree ownership

Current AlignFirst lifecycle guidance uses `alignfirst workspace setup` to adopt, and `workspace teardown` before the external owner's deletion. Adoption alone does not transfer ownership. The observations and verification table below describe the dated OpenClaw probe, including its explicitly tested removal path; they are not authorization to replace external deletion with `remove`.

OpenClaw removes a session's checkout after archiving, or after 7 idle days, only while HEAD is on the recorded `openclaw/<name>` branch. Switching the checkout to a ticket branch keeps it: `openclaw worktrees list --json` marks the record `gcProtection: "branch-moved"`, and `openclaw worktrees gc` defers it with that reason. From then on the AlignFirst workspace rules apply. `workspace setup` without a branch adopts the checkout under its directory name.

After `workspace remove` deletes the checkout, archiving succeeds and the next cleanup pass retires the orphan record: it leaves `worktrees list`, with no snapshot. The `openclaw/<name>` branch stays in the project repository in both cases. Capacity eviction (`worktreeMaxCount`, default 4096) can still purge a `branch-moved` checkout.

### Verification checks

| Check | Result |
| --- | --- |
| 1. `webchat` metadata, dashboard key from `session_status`, chained wake of that session | PASS |
| 2. A moved branch survives archiving and `openclaw worktrees gc` | PASS |
| 3. `workspace setup` without a branch adopts the checkout, status `ready`, `.plans` and `.local` linked | PASS |
| 4. A `MEDIA:` line becomes an attachment | PASS |
| 5. Archiving after `workspace remove` deleted the checkout fails nothing | PASS |

No fallback applies: the app adopts managed worktrees in place, attaches screenshots through `MEDIA:` lines, and the post-merge removal may remove the conversation's own worktree.

## Background model runs disabled by the harness and the seed

- `agents.defaults.promptCacheKeepWarm: false` stops paid cache requests while idle. Idle compaction requires two such requests. Foreground compaction still works.
- `agents.defaults.compaction.memoryFlush.enabled: false` prevents a memory flush before compaction.
- `plugins.slots.memory: "none"` removes memory-core, its search tools and its dreaming jobs.
- `update.checkOnStart: false` disables startup update telemetry.

OpenClaw now rejects `skills.workshop`. The plugin allowlist excludes `skill-workshop`. The `skillWorkshopPlugin` migration marker prevents Doctor from adding it back. The harness sets the marker explicitly. The seed's baseline setup and config writes set it before the seed applies the allowlist.

## Tool surface pinned by the harness and the seed

The harness and seed set `tools.toolSearch` and `tools.codeMode` to `false` so the model sees `message` and `thread_handoff` directly. Otherwise Code Mode can replace tools with a JavaScript bridge, and Tool Search can hide their schemas. OpenClaw evaluates Code Mode first (`src/agents/tool-surface-plan.ts`).

Both configurations deny `automations`, `create_goal`, `image_generate`, `sessions_create`, `sessions_send` and `sessions_spawn` to prevent autonomous model runs. The 2026.12.12 tool preview and provider request both excluded these tools.

Only the provider request showed `skill_library`. It requires user permission for library operations and works independently of Skill Workshop.

## Practical implications

- Keep top-level workspace files lean — every turn pays the token cost.
- Push everything situational (per-surface playbooks, per-project welcome docs) into nested files referenced by name from `AGENTS.md`. The agent reads them only when relevant.
- For a subagent's bootstrap task, list prerequisite reads explicitly — the subagent doesn't inherit the parent's read history.
- `sessions_spawn` accepts `task`, `label`, `thread: true|false`, `mode: "session"|"run"`, `context: "fork"|"isolated"`, `runTimeoutSeconds`. `"fork"` inherits the requester's transcript; `"isolated"` starts clean (still gets the filtered bootstrap subset).

## Surfaces, sessions, subagents

Three layers, easy to conflate:

- **Surface** — the chat container the user sees: a Discord DM, channel, or thread; a Slack channel or thread. Owned by Discord/Slack.
- **Session** — OpenClaw's state for one (agent × surface) pair: transcript, workspace bootstrap, prompt cache. Identified by a key like `agent:main:discord:channel:<id>` or `agent:main:subagent:<uuid>`. **Unit of inbound routing**: a user message arrives, OpenClaw picks the one session bound to that surface, and the message becomes the next user turn.
- **Subagent** — a _kind_ of session, one that was spawned by another session via `sessions_spawn`. Key always starts `agent:main:subagent:`. With `thread: true`, the subagent is bound to a freshly-created Discord thread and _is_ that thread's session.

The user-facing object is the surface. "Subagent" is just one way to attach a session to a thread.

### Inbound routing

One surface = one session at a time. Two surfaces = two transcripts, no shared state. If a user pastes the same message in a channel and in a thread, the bot answers twice from a cold start.

For Discord today:

- Channel messages → channel session (`agent:main:discord:channel:<id>`).
- Thread messages → the thread's regular canonical session unless an explicit subagent binding owns it. The handoff plugin can start that same regular session with a reply run before the first human reply.

A Discord thread is its own channel route: its session key is `agent:main:discord:channel:<threadId>`, indistinguishable from a channel session by key alone. A Slack thread key carries a suffix, `agent:main:slack:channel:<C…>:thread:<ts>`. A session's last delivery route is stored as `SessionEntry.delivery` since 2026.9.6; the legacy `lastChannel` / `lastTo` fields are gone. A bot's own posts never become inbound events, so a bot cannot start a session by posting into the surface.

### Outbound delivery (the surprising part)

Two regimes coexist:

- **Channel / DM / thread sessions** auto-stream their model text to their bound surface (block-streaming per `channels.discord.streaming`/`channels.slack.streaming`). Just generating text replies works — no tool call needed. For _cross-surface_ posting (open a thread, post into a different channel than the bound one, send attachments, react), the session uses the `message` tool with explicit targets.
- **Hidden subagents** default to an explicit message target (`src/agents/command/attempt-execution.ts`) and lose the `message` tool (`src/agents/agent-tools.policy.ts`). The parent receives a completion announcement and can relay the result. The earlier thread-bound probe used this path and saw no intermediate Discord posts.

On 2026.12.12, persistent sessions spawned with `visible: true` are interactive. They follow configured tool policy without the extra restrictions on hidden subagents. AlignFirst uses a regular thread session.

### Auto-stream delivers turn finals only on Anthropic (the commentary phase)

"Auto-stream" does not mean every text the model writes becomes a post. OpenClaw phase-tags Anthropic assistant text at the `tool_use` boundary: text followed by a tool call in the same run is `phase: "commentary"` (visible as `textSignature` on the trajectory's `messagesSnapshot` blocks), and the embedded subscriber **withholds commentary from durable block replies by design** — `isPhasePendingAnthropicText` in `src/agents/embedded-agent-subscribe.handlers.messages.update.ts`, plus its commentary and stream-phase tests. The channel plugin's deliver callback is never invoked for these texts, so no plugin-side wiring can recover them.

Practical consequences, verified on the harness (2026-07-28, trajectory-vs-bus diff, `claude-sonnet-5`):

- With an Anthropic model, a session's durable posts are its **turn finals** (unphased text ending the run) plus explicit `message` tool-posts. A setup turn that narrates "setting up the workspace", runs tools, then ends on a status line delivers only the status line. Instructions telling the assistant to "post" a mid-turn signal produce text that reaches the transcript but never the surface.
- The real plugins do not change this: Discord forwards commentary only in draft-preview _progress_ mode (`commentaryPayloadsEnabled` in `extensions/discord/src/monitor/message-handler.process-progress.ts`, ephemeral previews); Slack never does.
- The one durable, production-supported outlet is the **verbose lane** (`agents.defaults.verboseDefault: "on"` or `/verbose on`): commentary items become standalone `💬 <text>` progress messages (`deliverCommentaryProgressMessage` in `src/auto-reply/reply/dispatch-from-config.choose-route.ts`), at the cost of a `🛠️` summary per tool call.
- Provider asymmetry: `openai-completions` providers (qwen, glm) emit unphased text, so their mid-turn text **does** stream at `text_end`. Delivery shape differs per provider; scenario waits and playbook promises must not depend on mid-turn posts existing (Anthropic) or on their absence (qwen/glm).

### Patterns for thread work

We tested two ways to handle a Discord thread:

1. **Hidden subagent.** The parent posts the worker's final summary. The thread shows no intermediate updates.
2. **Explicit thread plus plugin-dispatched reply run — no subagent**. Deliver a native starter only when the channel triage selects project work, then dispatch a reply run on the canonical thread session. Channel and thread sessions are siblings, each owning its surface.

**Chosen for the AlignFirst Assistant:** Path 2. Discord keeps channel `autoThread: false` and uses anchored `message thread-create`. Slack keeps `replyToMode: "off"` and uses `message send` with an explicit root timestamp. `@alignfirst/service-openclaw-plugin` observes the confirmed native result, persists a pending handoff in its own SQLite database, and calls `runtime.channel.inbound.dispatchReply` from a clean asynchronous context owned by the handoff service. The plugin-built context sets `SenderName: "AlignFirst Service"`, no human sender ID, `WasMentioned: false`, and suppresses command interpretation. Its exact message body is `Take over this thread.`; routing and identity stay in context metadata. Core owns final delivery through the adapter's `durable` option with `to`, `threadId`, and `replyToId: null`. The turn's budget is `agents.defaults.timeoutSeconds`. This starts the session without `sessions_send`, a bound subagent, a human nudge, or an official-plugin trust exception.

### Wiring it up

The channel session opens a Discord thread through `message thread-create`, or populates a Slack thread through `message send` with explicit `threadId`. Native Slack automatic root routing would also derive the thread key, but it is disabled so ordinary channel conversation stays at root. The handoff plugin derives that same public canonical route and dispatches a reply run on it. The reply run records the session's last route itself. Later user messages resolve to the route normally. Ordinary replies in the active thread use normal delivery, not another message-tool send.

Two tool-call pitfalls seen in production and model runs. A tool result `Skipped due to queued user message.` means OpenClaw skipped the call because a new message was steered into the turn; the call has to be made again. A Discord `thread-reply` carrying both `target` and `threadId` fails with core's "conflicting target and delivery alias values"; Terra hit it routinely and lost thirty seconds per post on the retry.

#### Delivery receipt shapes

A Slack `send` is prepared by `extensions/slack/src/channel-actions.ts` and handled by core in `src/infra/outbound/outbound-send-service.ts`. Its result details are a `MessageSendResult`: `channel`, `to`, `via`, `result.target`, `result.messageId`, optional `result.receipt.threadId`, and `deliveryStatus`. `src/agents/embedded-agent-message-delivery.ts` adds `messageDelivery`; `details.ok` is absent. A team-qualified target stays on the plugin path and returns `{ ok, result }`, which the handoff plugin does not accept.

Discord `thread-create` stays on the plugin action path and returns `{ ok: true, thread }`, or a partial result when the initial message fails. `after_tool_call` receives the sanitized result plus `sessionKey` and `sessionId`; it receives no channel identity. The handoff plugin joins the event to the source context cached when `src/thread-handoff/tool.ts` instantiated the tool for that session (`src/thread-handoff/index.ts`, `src/thread-handoff/receipts.ts`).

The `message`, `browser`, and optional `thread_handoff` tools are profile-gated. The supported widening knob is `tools.alsoAllow` (merged in `src/agents/agent-tools.policy.ts`):

```jsonc
{
  "tools": {
    "profile": "coding",
    "alsoAllow": ["message", "browser", "thread_handoff"]
  }
}
```

Without `message` in `alsoAllow`, the channel session falls back to raw Discord REST via `exec` + `curl`. That still works for thread creation (and the thread-session routing still kicks in, since `resolveThreadSessionKeys` looks at the inbound `threadId` regardless of origin), but you lose transcript persistence, secret redaction, streaming previews, rate-limit retries, and observability through the standard tool result pipeline. Without `browser`, the workspace's promised browsing capability is unavailable.

### Discord vs Slack thread history — upstream gap

When a fresh thread session activates on Discord, its transcript starts **empty** — Slack can inject a `ThreadHistoryBody` of up to `thread.initialHistoryLimit` (20 by default), but Discord has no equivalent path (the API capability exists in `readMessagesDiscord()`, just not wired into thread-session init).

The channel therefore posts the complete request in the visible starter. After the static takeover message, the playbook claims the current session and reads that starter through `message action: "read"`, combining it with human replies and its transcript. Immediately before its first coding delegation, the takeover turn reads again to catch human instructions that arrived during setup. Human turns also read history to recover answers and `[WORKSPACE]` state. The `message` tool description supports the same read path: it ends with `Missing thread context: action="read" + threadId.` when the channel supports reads (`buildMessageToolDescription` in `src/agents/tools/message-tool-discovery.ts`).

### External-plugin reads require a channel-turn capability

OpenClaw checks the conversation and account before an external plugin can read messages (`src/channels/plugins/message-action-dispatch.ts`). The 2026.12.12 suite verifies that a turn started by the `agent` method cannot read through a channel mock. Session events also lack the required capability (`mintReplyMessageActionTurnCapability` in `src/auto-reply/reply/agent-runner-utils.ts`).

Bundled Slack and Discord set `providerOwnedReadGates: true`. They apply their own read policies, which the mocks cannot test.

In five earlier takeover probes, the `agent` method left no channel reply run for human messages to queue behind. The messages failed the session-entry claim and never reached the transcript. With `runtime.channel.inbound.dispatchReply`, they queue normally.

The plugin's reply runs mint the message-action turn capability without a sender ID. A takeover turn can therefore recover its request through a thread-history read, just as a human turn can. The read uses the current channel, full `chat_id` as `target`, and bare thread ID. The later pre-coding read catches a hold or scope correction queued during setup.

## `expectsCompletionMessage` — control the parent handoff

`sessions_spawn` also accepts `expectsCompletionMessage: boolean` (default `true`). When `true`, OpenClaw injects a synthetic user-role message into the **parent's** transcript as soon as the child finishes a turn:

```text
[Internal task completion event]
…
A completed subagent task is ready for parent review. Otherwise send a truthful
user-facing update.
```

The reply instruction is hardcoded in `src/agents/subagents/announce/subagent-announce.ts` (`buildAnnounceReplyInstruction()`). It asks the parent to review the result and send a truthful user-facing update.

Either spawn option, `expectsCompletionMessage: false` or `collect: true`, suppresses the handoff. Child cleanup still runs. `agents.defaults.subagents.announceTimeoutMs` controls only the delivery timeout.

### Announce-reply routing — by subagent binding, not parent session

When the parent does react to the announce (default, `expectsCompletionMessage: true`), its reply is **not** routed to the parent's bound channel as the session key suggests. Empirical observation on Discord: a parent session keyed `agent:main:discord:channel:<channelId>` whose subagent was spawned `thread: true` posts its announce-reply **into the thread**, not into the parent channel.

So the destination follows the **child's** binding, not the parent's. Keep the announce enabled when the result must reach that surface.

## Debugging: see what the model actually receives

The agent is otherwise a black box. A handful of env vars unlock raw introspection. Set them on the gateway's environment (for a `systemd --user` gateway, a drop-in like `openclaw-gateway.service.d/debug.conf`; in the test harness, on the `gateway` service in `docker-compose.yml` or via `.env.local`).

| Var | What it captures | Output |
| --- | --- | --- |
| `OPENCLAW_ANTHROPIC_PAYLOAD_LOG=1` | Full Anthropic API request + response per turn (system prompt, tools, messages, model output). The most useful single flag. | `~/.openclaw/logs/anthropic-payload.jsonl` |
| `OPENCLAW_RAW_STREAM=1` | Raw event stream the runtime emits (messages, tool calls, responses) as JSONL. Override path with `OPENCLAW_RAW_STREAM_PATH`. | `~/.openclaw/logs/raw-stream.jsonl` |
| `OPENCLAW_CACHE_TRACE=1` (+ `OPENCLAW_CACHE_TRACE_SYSTEM=1`, `OPENCLAW_CACHE_TRACE_PROMPT=1`) | Anthropic prompt-cache breakpoints and reuse. Useful to verify the bootstrap files land in a cached prefix. | `~/.openclaw/logs/cache-trace.jsonl` |
| `OPENCLAW_DEBUG_MODEL_PAYLOAD=tools\|summary\|full-redacted` | Stderr summary of each model call. Lighter than the payload log. | stderr / journal |

OpenClaw captures trajectories by default. Set `OPENCLAW_TRAJECTORY=0` to disable capture. Export a session with `openclaw sessions export-trajectory --session-key <key>`. The diagnostic limit of about 64 nodes can replace most messages in `model.completed` with `"[Truncated]"`.

The `trajectory_runtime_events` table lives in `~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`. When `event_codec` is `br`, decompress `event_payload` with Brotli. Otherwise read `event_json`.

That cap is why the test harness reads the **session transcripts** instead (`transcript_events` in the same store — the conversation record the gateway replays, appended per message). The scenario runner extracts a conversation's transcripts through the exec-watcher RPC (`transcript-dump.js`) to attribute per-turn tool calls and cost (provider-neutral — works under any LiteLLM provider), and archives them as `transcripts.json` in each cell's artifact dir. If no agent store exists yet, the runner logs `agentToolCall parsing skipped: no agent session store found in the gateway` and reports `agentTurns: 0`.

Disable the debug vars once done — the JSONL files grow per turn.
