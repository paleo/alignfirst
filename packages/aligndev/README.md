# aligndev

Autonomous software development. You say what you want; the assistant drives the coding agents and brings you the decisions.

`aligndev` is the assistant's CLI: the assistant runs it, you never do. See the [product page](https://alignfirst.paroi.tech/aligndev) for an overview.

## Installation

Requirements:

- Node.js 22.13 or later, or Bun.
- Linux or macOS, or Windows through WSL.

### In a Coding Agent

A Claude Code, Codex, Pi or Antigravity session becomes the assistant. Install the `aligndev` skill, then restart the agent. The skill runs, through Node.js, the AlignDev CLI version it was released with:

```sh
npx skills add https://github.com/paleo/alignfirst --global --skill aligndev
```

<details>
<summary>Other variants: for Bun and with unpinned CLI</summary>

#### Unpinned CLI version

```sh
npx skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/unpinned --global --skill aligndev
```

#### With Bun

```sh
bunx --bun skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/bun --global --skill aligndev
```

#### Unpinned CLI version, with Bun

```sh
bunx --bun skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/bun-unpinned --global --skill aligndev
```

</details>

Open a session in your project and ask:

> Run `npx -y alignfirst setup guide coding-agent-assistant` and prepare this project for AlignDev.

### As an OpenClaw Bot

The assistant runs on a server, under its own name in Slack or Discord. Install the setup skill for the coding agent that will prepare the deployment:

```sh
npx skills add https://github.com/paleo/alignfirst --global --skill aligndev-openclaw-setup
```

Then ask that agent:

> Create an AlignDev assistant on OpenClaw.

## Usage

In a coding agent, start a session in your project and invoke `/aligndev` in Claude Code or Antigravity, `$aligndev` in Codex, or `/skill:aligndev` in Pi. On OpenClaw, write to the bot in its channel: each task gets its own thread.

Then say what you want, the way you would to a developer on your team. The assistant isolates each task in its own workspace and hands the coding to an AI coding agent, which follows the AlignFirst protocols: specify, plan, implement. It reads the agent's work, tests it, asks you what only you can decide, and opens the pull request.

A session started on a ticket branch works on that ticket in place. Started on `main`, it drives several tasks, each in its own worktree.
