# AlignFirst monorepo

Companion products for AI-assisted software work. They can be used independently.

Home page: **[alignfirst.paroi.tech](https://alignfirst.paroi.tech/)**.

## How to upgrade

If you installed the AlignFirst skills with `npx skills`, including the former AlignDev, remove them:

```sh
npx skills remove --global --yes paleo/alignfirst
```

Then follow [Install](#install).

If AlignDev had settings, ask your agent: "Run `alignfirst setup guide`. Upgrade AlignFirst in this project."

> AlignDev is renamed _AlignFirst Assistant_, and its CLI is merged into the _AlignFirst_ CLI, now the only CLI. The `/aligndev` skill is renamed `/alassistant`.

## Install

The CLI installs itself under `~/.alignfirst/install/`, puts `alignfirst` on your `PATH`, and updates itself and the skills.

1. Install the CLI and the command skills:

   ```sh
   npx -y alignfirst install --with-command-skills
   ```

   Or install with Bun: `bunx --bun alignfirst install --with-command-skills`.

2. Restart your coding agent, then ask it in your project:

   > Run `alignfirst setup guide`. What can I set up?

See [the CLI README](packages/alignfirst/README.md#install) for update, uninstall, pins and the skills.

Without the installed CLI, such as on native Windows, use [the `npx` variant](packages/alignfirst/README.md#the-npx-variant) of the skills.

## Skills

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
| AlignFirst Assistant | `/alassistant <request>` | Turn your session into an assistant that delegates the coding to agent sessions. |

## `alignfirst` CLI

The `alignfirst` CLI provides the AlignFirst workflows. See [the CLI README](packages/alignfirst/README.md) for installation and usage.

### Docmap - Agent-discoverable documentation

`alignfirst docmap` is a lightweight table of contents that lets agents navigate documentation files. This way we have one set of docs, shared by humans and AI agents. See [packages/docmap/README.md](packages/docmap/README.md).

### Workspaces - Local environments with worktrees

`alignfirst workspace` and `alignfirst dev`, backed by `@alignfirst/workspace`, prepare and run language-neutral Git-worktree environments without consumer JavaScript wrappers. See [packages/workspace/README.md](packages/workspace/README.md).

## AlignFirst Assistant

The AlignFirst Assistant runs in Claude Code, Codex, Pi, Antigravity, Grok Build or OpenClaw. You talk to the assistant, and it delegates coding to an AI agent through the AlignFirst protocols. It runs through the `alignfirst` CLI. See [the AlignFirst Assistant](packages/alignfirst/README.md#alignfirst-assistant).

### Dispatcher

A dispatcher works on several tickets at once: a list, the children of an epic or the ready tickets of your tracker. It claims each ticket and hands it to an assistant of its own, which carries it to a pull request. The assistants work without you: the dispatcher asks you their questions in the tracker, and relays your answers and your reviews to them. By default, every pull request waits for your review.

The project needs a `dispatcher` section in its `alignfirst.json`. Start the dispatcher there with `alignfirst dispatcher run --message "<your request>"`. The run waits out a usage limit: the dispatcher and its assistants restart by themselves once the limit is lifted. See [The Dispatcher](packages/alignfirst/README.md#the-dispatcher).

### AlignFirst Assistant for OpenClaw

AlignFirst Assistant for OpenClaw deploys the assistant as an OpenClaw bot. One deployment is a dedicated service account running it under its own name and channel identity. See [As an OpenClaw Bot](packages/alignfirst/README.md#as-an-openclaw-bot).

[`@alignfirst/service-openclaw-plugin`](packages/service-openclaw-plugin/README.md) supplies an assistant's OpenClaw capabilities under plugin ID `alignfirst-service`. Its first capability, thread handoff, durably activates the ordinary thread session after confirmed native starter delivery.

## OpenClaw Test toolkit

`@alignfirst/openclaw-test` and three companion channel packages are a Dockerised regression-test harness that drives OpenClaw through synthetic Discord and Slack channels. See [packages/openclaw-test/README.md](packages/openclaw-test/README.md).

---

## Set up your project

The AlignFirst CLI guides your agent through the setup of these tools. In your project, ask your agent:

```text
Run `npx -y alignfirst setup guide`. What can I set up in this project?
```

---

## Contribute

After a fresh clone:

```sh
mkdir .plans
npx -y alignfirst workspace setup
```
