---
title: Manual Gateway Sandbox
summary: Start the test gateway, probe thread handoff and drive an app conversation without the scenario runner.
read_when:
  - probing the plugin or a playbook change by hand outside the scenario runner
---

# Manual Gateway Sandbox

## Start the stack

From `openclaw-assistant-tests/`:

```sh
npm run env:up
docker compose -p openclaw-assistant-tests-w1 exec gateway sh
```

The worker-one project is `<consumer-directory>-w1`; here it is `openclaw-assistant-tests-w1`. The stack publishes no host ports. Run bus requests inside its network at `http://bus:43123`.

## Inject and inspect a message

Inside the gateway container:

```sh
curl -sS -X POST -H 'content-type: application/json' \
  --data '{
    "accountId": "<channel id>",
    "conversation": {
      "kind": "channel",
      "id": "<conversation id>",
      "title": "<title>"
    },
    "senderId": "<id>",
    "senderName": "<name>",
    "text": "<text>",
    "threadId": "<optional>"
  }' \
  http://bus:43123/v1/inbound/message

curl -sS http://bus:43123/v1/state
```

From the host, the helper supplies the test sender `ROBIN01` and runs the same request through Compose:

```sh
sandbox/inbound.sh <channel> <conversation-id> <text> [thread-id]
```

The helper addresses the project `openclaw-assistant-tests-w1`, so it fails in a consumer copy under another name.

## Drive a conversation

An app conversation needs no bus: run the gateway methods the apps use, inside the gateway container.

```sh
# Home is agent:main:main. Without cwd, a conversation runs on the agent workspace.
openclaw gateway call sessions.create --params '{"label":"probe"}' --json
# On a project folder, with a managed worktree on branch openclaw/<name>:
openclaw gateway call sessions.create \
  --params '{"label":"probe","cwd":"/home/assistant/projects/nimbus","worktree":true,"worktreeName":"probe"}' --json

openclaw gateway call chat.send \
  --params '{"sessionKey":"<key>","message":"<text>","idempotencyKey":"<uuid>"}' --json
openclaw gateway call chat.history --params '{"sessionKey":"<key>","limit":50}' --json

openclaw gateway call sessions.reset --params '{"key":"agent:main:main"}' --json
openclaw gateway call sessions.patch \
  --params '{"key":"<key>","archived":true,"expectedSessionId":"<sessionId>"}' --json
openclaw worktrees list --json
```

Give each message a fresh `idempotencyKey`. The run is over when the `chat.history` response has no `inFlightRun`. [OpenClaw Context Engineering](./openclaw-context-engineering.md#gateway-contract) records the parameters and responses of these methods.

## Probe the gateway

Run these inside the gateway container:

```sh
openclaw thread-handoff list --json
openclaw thread-handoff receipts --json
openclaw system event --session-key <key> --mode now --text '<event>'
openclaw gateway call agent --params '{"sessionKey":"<key>","message":"<message>","deliver":true,"replyChannel":"<channel>","replyTo":"<target>","replyAccountId":"<account>","threadId":"<thread>","timeout":<seconds>}' --expect-final
openclaw agent --session-key <key> --deliver --timeout 0 --message '<message>'

sqlite3 -readonly ~/.openclaw/thread-handoff/state.sqlite \
  "select count(*) from receipts; select count(*) from handoffs;"
sqlite3 -readonly ~/.openclaw/agents/main/agent/openclaw-agent.sqlite \
  "select json_extract(event_json,'\$.message.details') from transcript_events
   where json_extract(event_json,'\$.message.toolName')='message'
   order by created_at desc limit 1;"
```

This query reads only inline JSON. On OpenClaw 2026.12.12, larger live events can have a null `event_json`. Decompress `event_zstd` with `node:zlib` to read them. Cold-archive index rows can lack both payloads. After an upgrade, check `.schema transcript_events`.

`gateway call agent --expect-final` and `openclaw agent --session-key` start regular turns through the `agent` method; they remain useful generic probes.

`system event --mode now` queues a turn in the target session, as the wake that the guide chains after `alignfirst code`. To test OpenClaw's own completion notice, let a background `exec` finish.

The transcript records only part of the prompt: inspect the provider request to see all of it. For deeper traces, set the gateway variables documented in [OpenClaw Context Engineering](./openclaw-context-engineering.md#debugging-see-what-the-model-actually-receives): `OPENCLAW_ANTHROPIC_PAYLOAD_LOG`, `OPENCLAW_RAW_STREAM`, `OPENCLAW_CACHE_TRACE`, and `OPENCLAW_DEBUG_MODEL_PAYLOAD`.

Only a real Slack workspace, with `@openclaw/slack` and a test app, shows the channel itself.
