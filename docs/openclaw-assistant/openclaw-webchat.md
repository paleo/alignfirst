---
title: OpenClaw Webchat Surface
summary: The gateway facts behind app conversations, the methods that drive them, and the life of their managed worktrees.
read_when:
  - changing how the assistant works in an OpenClaw app conversation
  - driving a gateway through its methods, by hand or from the harness
---

# OpenClaw Webchat Surface

The Control UI and the desktop and mobile apps of OpenClaw are clients of one gateway surface, `webchat`. The user creates each conversation, so the plugin plays no part there. The facts below were probed on the harness gateway at OpenClaw 2026.10.5, with Terra, through the gateway methods the apps use. [OpenClaw Context Engineering](./openclaw-context-engineering.md) holds the facts shared with the channel surfaces.

## What a conversation sees

- **Turn metadata.** A human turn carries `channel`, `provider` and `surface` set to `webchat`, and `chat_type: "direct"`. It carries no `chat_id`, `topic_id` or `conversation_label`. `session_status` reports the route with `channel: "webchat"` and `to: <session key>`. The transcript stores no inbound metadata.
- **Session keys.** Home is `agent:<agentId>:main`. `sessions.create` returns `agent:<agentId>:dashboard:<uuid>`.
- **Completion.** A background `exec` that chains `openclaw system event --mode now --session-key <KEY>` wakes the conversation, and the reply lands in its transcript. The native exec completion runs first. The system event then runs as a heartbeat turn, once the session is idle.
- **Working directory.** A conversation created with `cwd` and `worktree: true` runs in the checkout `<stateDir>/worktrees/<fingerprint>/<name>`, on branch `openclaw/<name>` from the freshly fetched `origin/main`. Without `cwd`, it runs `exec` in `~/.openclaw/workspace`.
- **Attachments.** A `MEDIA:<path>` line of a final reply becomes an image attachment, for a path in the agent workspace or in a project's `.local`.

The probes did not rerun these facts live:

- the `exec` environment, with `OPENCLAW_CHANNEL_CONTEXT` and no session key;
- the bootstrap load in a worktree conversation;
- the rename through the `sessions` tool, by the creator only;
- the `message` tool on `webchat`;
- the required reply on a direct turn.

## Gateway contract

The harness runs `openclaw gateway call <method> --params '<json>' --json` in the gateway container. A `cwd` outside the agent workspaces requires the `operator.admin` scope. The first attempt of the CLI then fails with `FORBIDDEN` in the gateway log, and the retry succeeds with that scope.

- **`sessions.create`** — params `label?`, `cwd?` (an absolute gateway path), `worktree?`, `worktreeName?` (`^[a-z0-9][a-z0-9-]{0,63}$`), `worktreeBaseRef?`, `message?`. Without `message`, it returns once the worktree is ready. The response carries `key`, `sessionId`, `entry`, and `worktree: { id, path, branch }` when a worktree was created. The checkout path is in `worktree.path` and in `entry.sessionRoot`.
- **`chat.send`** — params `sessionKey`, `message`, `idempotencyKey` (required), `timeoutMs?`. It returns when the run starts, with `{ runId, status: "started" }`. `runId` equals the idempotency key.
- **`chat.history`** — params `sessionKey`, `limit?`. The response carries `messages`, and `inFlightRun` while a run is active. A message has `role` (`user`, `assistant`, `toolResult` or `system`), `content`, `timestamp` (epoch milliseconds) and `__openclaw.seq`. User content is a string. Assistant content is an array of `thinking`, `toolCall`, `text` and `image` blocks, and an assistant message carries `__openclaw.runId` and `stopReason`. History hides the heartbeat poll message, so `runId` delimits the turns.
- **Attachments.** An attachment is an `image` block whose `url` lies under `/api/chat/media/outgoing/<session key>/`. The transcript keeps the text in `content`, the path in `openclawDelivery.mediaUrls` and the block in `openclawDisplayContent`.
- **`sessions.reset`** — params `key`, `expectedSessionId?`, `reason?`. It resets in place: the `sessionId` stays, and the history restarts with a `system` message `Reset`.
- **Archive** — `sessions.patch` with `{ key, archived: true, expectedSessionId }`. It fails with `INVALID_REQUEST` without `expectedSessionId`, and returns before the background cleanup of the checkout.

## Managed worktrees

OpenClaw removes a session's checkout after archiving, or after 7 idle days, only while its HEAD is on the recorded `openclaw/<name>` branch. A checkout switched to a ticket branch stays: `openclaw worktrees list --json` marks it `gcProtection: "branch-moved"`, and `openclaw worktrees gc` defers it. Capacity eviction (`worktreeMaxCount`, 4096 by default) can still purge it. The `openclaw/<name>` branch stays in the project repository.

After `workspace remove` deletes the checkout, archiving still succeeds, and the next cleanup pass retires the orphan record. Adoption by `alignfirst workspace setup` leaves the deletion to OpenClaw, so the guides run `workspace teardown` before OpenClaw deletes the checkout.
