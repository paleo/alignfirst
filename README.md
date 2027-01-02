# AlignFirst

Run your coding agents from your issue tracker. The dispatcher picks up tickets from Linear, GitHub or GitLab, delegates them to assistants, and asks its questions in the comments.

[Watch the dispatcher demo on YouTube](https://youtu.be/j-TtsP1tx0k) (2 min 47 s)

Prefer to stay in your terminal? Use the same workflow (spec, plan, code, review) in Claude Code, Codex and other agents.

[Website](https://alignfirst.paroi.tech/) · [Install](#install) · [Set up a dispatcher](#set-up-a-dispatcher)

## Delegate the work

### Dispatcher

Each ticket gets its own assistant, in its own workspace. The dispatcher relays your comments to it and follows the pull request up to the merge.

[Presentation](https://alignfirst.paroi.tech/dispatcher) · [Reference](packages/alignfirst/README.md#the-dispatcher)

### Assistant

The assistant is the same delegation, in a conversation. Invoke `/alassistant` in your coding agent (`$alassistant` in Codex, `/skill:alassistant` in Pi) and say what you want. It hands the coding to agent sessions, reads and tests their work, and brings you the decisions.

[Presentation](https://alignfirst.paroi.tech/assistant) · [Reference](packages/alignfirst/README.md#alignfirst-assistant)

## Equip your project and your agents

Adopt each tool on its own.

### Docmap

One set of docs serves humans and agents. `alignfirst docmap` gives an agent the table of contents of `docs/`, and it reads the documents relevant to its task.

[Demo](https://alignfirst.paroi.tech/docmap) · [Reference](packages/docmap/README.md)

### Workspaces

Several tasks run side by side. `alignfirst workspace` prepares a Git worktree for each task, and `alignfirst dev` starts its dev services on their own ports, for any stack.

[Demo](https://alignfirst.paroi.tech/workspaces) · [Reference](packages/workspace/README.md)

### Spec-First Workflow

You and your agent agree before the code is written: a specification, then plans, then the implementation.

Use `/` in Claude Code, Antigravity and Grok Build, `$` in Codex, or `/skill:` in Pi (for example `/skill:alspec`).

| Protocols | Command | Result |
| --- | --- | --- |
| Specification | `/alspec <request>` | Discuss and write a technical specification. |
| Planning | `/alplan` | Turn a specification into one or more implementation plans. |
| Align and do | `/al <request>` | Discuss and implement a small change, then write a summary. |
| Description | `/aldescription` | Summarize the work and propose a commit message. |
| Review | `/alreview` | Review the current branch against its base. |
| Merge | `/almerge` | Resolve merge or rebase conflicts. |
| Catch up | `/alcatchup` | Load the current ticket history and continue. |
| Catch up and AAD | `/alcatchupaad <request>` | Load ticket history, then start AAD. |
| Catch up and spec | `/alcatchupspec <request>` | Load ticket history, then start specification. |

[Demo](https://alignfirst.paroi.tech/spec-first) · [Reference](packages/alignfirst/README.md#protocols)

## Install

1. Install the CLI and the command skills:

   ```sh
   npx -y alignfirst install --with-command-skills
   ```

   Or install with Bun: `bunx --bun alignfirst install --with-command-skills`.

2. Restart your coding agent, then ask it in your project:

   > Run `alignfirst setup guide`. What can I set up?

   The guide leads your agent through the setup of the tools you choose.

The CLI installs itself under `~/.alignfirst/install/`, puts `alignfirst` on your `PATH`, and updates itself and the skills. See [the CLI README](packages/alignfirst/README.md#install) for update, uninstall, pins and the skills.

Without the installed CLI, such as on native Windows, use [the `npx` variant](packages/alignfirst/README.md#the-npx-variant) of the skills.

### Set up a dispatcher

In your project, ask your agent:

```text
Run `alignfirst setup guide`. Help me configure a dispatcher, and explain how I can run it.
```

Then `alignfirst dispatcher run --profile <name>` starts it, on the agent profile you choose.

## OpenClaw

- [AlignFirst Assistant for OpenClaw](packages/alignfirst/README.md#as-an-openclaw-bot) — the assistant as a bot, under its own name in Slack or Discord.
- [`@alignfirst/service-openclaw-plugin`](packages/service-openclaw-plugin/README.md) — the OpenClaw gateway plugin of this assistant.
- [`@alignfirst/openclaw-test`](packages/openclaw-test/README.md) — a Dockerised regression-test harness that drives OpenClaw through synthetic Slack and Discord channels, with its three channel packages.

## Contribute

After a fresh clone:

```sh
mkdir .plans
npx -y alignfirst workspace setup
```
