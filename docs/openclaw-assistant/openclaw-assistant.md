---
title: AlignFirst Assistant for OpenClaw
summary: The maintainer's map of the AlignFirst Assistant on OpenClaw, its layers and the path of a turn.
read_when:
  - onboarding to the AlignFirst Assistant for OpenClaw
  - changing how a channel, a thread or an app conversation reaches the playbook
---

# AlignFirst Assistant for OpenClaw

This document is the entry point for working on the AlignFirst Assistant for OpenClaw in this repository. The [`alignfirst-openclaw-setup`](../../skills/alignfirst-openclaw-setup/SKILL.md) skill creates and deploys an assistant. The guides and their render are shared with the coding-agent assistant: see [AlignFirst Assistant Architecture](../assistant-architecture.md).

## Three layers

| Layer | Source | Loaded |
| --- | --- | --- |
| Workspace | The bootstrap files of the OpenClaw instance: [`openclaw-assistant-tests/workspace/`](../../openclaw-assistant-tests/workspace/) for the harness, the template of the setup skill for a deployment | By OpenClaw, into every turn |
| Playbook | The guides of `alignfirst assistant guide`, rendered from `packages/alignfirst/templates/assistant/` for a Slack thread, a Discord thread or an app conversation | By the assistant, through `exec`, when a turn needs them |
| Plugin | [`@alignfirst/service-openclaw-plugin`](../../packages/service-openclaw-plugin/README.md), plugin ID `alignfirst-service`, shown as AlignFirst Service | By the gateway. It starts the thread sessions. |

The workspace `AGENTS.md` makes `alignfirst assistant guide` the first action of every activation, and holds no copy of the playbook.

## How a turn flows

```mermaid
flowchart TD
  M[Message] --> A["Workspace AGENTS.md, injected by OpenClaw"]
  A --> E["Entry guide: alignfirst assistant guide"]
  E -->|"channel is webchat"| W["working-session, app"]
  E -->|"metadata carries topic_id"| T["working-session, Slack or Discord"]
  E -->|"otherwise"| C["channel-handling, Slack or Discord"]
  W -->|"Home, the default conversation"| H["Answer chat; send a request to a new conversation"]
  W -->|"work conversation"| D["code: the delegation guide, on the first turn"]
  T --> D
  D --> R["Runbooks: change for a request that changes code, the others when their situation arises"]
  R --> X["alignfirst code, in the background"]
```

OpenClaw injects only the workspace. The assistant pulls every guide through `exec`, and an entry topic prints the surface's playbook before the topic. The entry guide is procedural, and the delegation guide comes next, on the first turn of a working session. The workflows of a change live in the `change` runbook, read once a change is routed. The file read first sets the frame of a turn ([Writing Instructions for OpenClaw](./writing-instructions-for-openclaw.md#the-file-read-first-sets-the-frame)). The delegation guide also holds the completion procedure, so it sits in the delegating session's transcript when the completion turn arrives.

## Thread sessions

A channel session answers ordinary messages at its root. For project work, it posts a starter in a thread and hands the thread over to the thread session, which does the work:

```mermaid
sequenceDiagram
  participant C as Channel session
  participant P as Plugin
  participant T as Thread session
  C->>C: post the starter in a thread, with final: false
  P->>P: keep a receipt of the delivered starter
  C->>P: thread_handoff start
  C->>C: end the turn on NO_REPLY
  P->>T: "Take over this thread." as a reply run
  T->>P: thread_handoff claim
  T->>T: read the thread, set up the workspace, delegate
```

A thread session inherits nothing from the channel session, so the starter carries the whole request. A thread that a human opens takes the same path without a handoff: every turn of a thread starts with a claim. The completion turn and the later turns stay on the same thread session. `channel-handling` and `working-session` hold the steps, and [AlignFirst Service OpenClaw Plugin](./openclaw-plugin.md) the reasons for the handoff.

## App conversations

The Control UI and the desktop and mobile apps are clients of one gateway surface, `webchat`. The user creates each conversation, so no plugin is involved: no starter, no handoff, no `message` tool. Home, the app's default conversation, answers ordinary conversation and redirects any actionable request to a new conversation, without project work. Every other app conversation is a working session that follows the `codingAgent` conversation model on OpenClaw's machinery, and the templates share that text through `{{#conversation}}` blocks. [OpenClaw Webchat Surface](./openclaw-webchat.md) holds the gateway facts behind it.

## A coding agent as the assistant

The same templates serve a second platform, `codingAgent`: a Claude Code, Codex, Pi, Antigravity or Grok Build session acting as the assistant. `alignfirst assistant guide` derives the platform from the assistant's harness at each invocation ([The Guide Render](../assistant-architecture.md#the-guide-render)). The setup topic `coding-agent-assistant` installs it.

## Where to read next

- [AlignFirst Service OpenClaw Plugin](./openclaw-plugin.md) — why the plugin exists, what bounds it, and the approaches it rejected.
- [OpenClaw Context Engineering](./openclaw-context-engineering.md) — what OpenClaw loads, routes and delivers.
- [Assistant Templates](../assistant-templates.md) and [Writing Instructions for OpenClaw](./writing-instructions-for-openclaw.md) — the structure and the wording of the guides.
- [Running the OpenClaw Tests](./running-openclaw-tests.md) — the harness `openclaw-assistant-tests/`: setup, scenario selection and the offline suites.
- [OpenClaw Test Harness Architecture](./openclaw-test-architecture.md) — the internals and the results of the harness.
- [Upgrading OpenClaw](./upgrading-openclaw.md) — the move to a new OpenClaw release.

## Deployment

The setup skill assembles a version-controlled admin repository from a common base, one channel overlay, one coding-agent overlay and the optional dev-server gateway. The coding-agent overlays cover Claude Code, Codex and Pi, and the inventory helper of a deployment rejects Antigravity and Grok Build (`base/infra/openclaw/deployment-profiles.mjs` in the template). The skill and its runbooks are the reference of a deployment: the native directories, the hardening, the Pi authentication exception.

### Pi deployment gate

`npm run test:openclaw-templates` checks the deployment templates offline, after a build of `alignfirst`. It renders three combinations of coding agent and surface. It checks the script syntax, the validation by the real CLI, the default, custom and multi-profile inventories, and the idempotence of the JSON and managed blocks.

Privileged and native commands are stand-ins that journal each call, with the resulting owner, mode and immutable flag. In the runbooks fixture, a guard module preloaded into every Node process fakes ownership and immutability. A run of the pinned Pi uses fake credentials, disposable state and no network. It proves the startup without a model, the discovery of reserved resources and the credential writes beside read-only resources. The maintenance fixtures cover success, failure, signals, partial unlock, snapshot restoration and backup mapping. The runtime fixtures cover the Node selection of the launcher and of the project tools.

This evidence certifies neither the kernel's enforcement of ownership and immutable flags, nor real containment. Service-user enforcement, OAuth login and renewal, reboot, recovery and acceptance in a channel conversation must still run on a deployment host.
