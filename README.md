# AlignFirst monorepo

Companion products for AI-assisted software work. They can be used independently.

Home page: **[alignfirst.paroi.tech](https://alignfirst.paroi.tech/)**.

## From AlignDev to AlignFirst Assistant - HOW TO UPGRADE

> The _AlignDev_ CLI is merged into the _AlignFirst_ CLI, now the only CLI. AlignDev is renamed _AlignFirst Assistant_, and the `/aligndev` skill is renamed `/alassistant`. First, [install the CLI](#install) with `npx -y alignfirst install`.

To install the CLI and the new skill manually:

```sh
npx -y alignfirst install
npx skills remove -g aligndev
npx skills add https://github.com/paleo/alignfirst --global --skill alassistant
```

Or (if your AlignDev had settings) just ask your agent:

```text
The `aligndev` skill and setup are outdated. Run `npx -y alignfirst setup guide`, understand the output. We don't want to rename the `_aligndev` session directories: we keep them for history, except for the most recent sessions that could be not finished. Ask your user for confirmation before upgrading your setup. When you write to your user, avoid any wall of text, be concise and simple, however give all the context your user need.
```

## Install

Install the CLI first. It installs itself under `~/.alignfirst/install/`, puts `alignfirst` on your `PATH`, and updates itself:

```sh
npx -y alignfirst install
```

With Bun: `bunx --bun alignfirst install`. See [the CLI README](packages/alignfirst/README.md#install) for update, uninstall and pins.

Then install the command skills. They call the installed CLI:

```sh
npx skills add https://github.com/paleo/alignfirst --global \
  --skill alspec --skill alplan --skill al --skill almerge \
  --skill alreview --skill aldescription --skill alcatchup \
  --skill alcatchupaad --skill alcatchupspec --skill alassistant \
  --skill aldispatcher
```

Without the installed CLI, such as on native Windows, use [the `npx` variant](packages/alignfirst/README.md#the-npx-variant) of the skills.

## Skills

These examples use the `/` form. Replace it with `$` in Codex, or with `/skill:` in Pi (for example `/skill:alspec`).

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
| Dispatcher | `/aldispatcher <request>` | Turn your session into a dispatcher that hands each ticket to an assistant of its own and tracks them. |

## `alignfirst` CLI

The `alignfirst` CLI provides the AlignFirst workflows. See [the CLI README](packages/alignfirst/README.md) for installation and usage.

### Docmap - Agent-discoverable documentation

`alignfirst docmap` is a lightweight table of contents that lets agents navigate documentation files. This way we have one set of docs, shared by humans and AI agents. See [packages/docmap/README.md](packages/docmap/README.md).

### Workspaces - Local environments with worktrees

`alignfirst workspace` and `alignfirst dev`, backed by `@alignfirst/workspace`, prepare and run language-neutral Git-worktree environments without consumer JavaScript wrappers. See [packages/workspace/README.md](packages/workspace/README.md).

## AlignFirst Assistant

The AlignFirst Assistant turns a Claude Code, Codex, Pi or Antigravity session, or an OpenClaw bot, into an **assistant**: you talk to it, and it delegates the coding to an AI coding agent through the AlignFirst protocols. It runs through the `alignfirst` CLI. See [the AlignFirst Assistant](packages/alignfirst/README.md#alignfirst-assistant).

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
