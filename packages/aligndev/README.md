# aligndev

Autonomous software development. You say what you want; the assistant drives the coding agents and brings you the decisions.

`aligndev` is the assistant's CLI: the assistant runs it, you never do. See the [product page](https://alignfirst.paroi.tech/aligndev) for an overview.

## Installation

Requirements:

- Node.js 22.13 or later, or Bun.
- Linux or macOS, or Windows through WSL.

### In a Coding Agent

A Claude Code, Codex, Pi or Antigravity session becomes the assistant. Install the `aligndev` skill, then restart the agent:

```sh
npx skills add https://github.com/paleo/alignfirst --global --skill aligndev
```

<details>
<summary>With Bun</summary>

```sh
bunx --bun skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/bun --global --skill aligndev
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

## Why you are protected despite the Snyk red flags

On skills.sh, Snyk flags the skills because each one runs an unpinned package through `npx -y`. This is expected: a skill is a stub, and its instructions come from the npm package.

GitHub Actions builds and signs every stable release, and npm certifies the source commit it was built from. Anyone can audit the exact code of a release: the Provenance box of its npm page shows it. Provenance proves where a package comes from; it covers the AlignFirst tarballs only, and opt-in preview versions carry none.

### Pin the version

By default, the runner follows each release. A pin installs an exact version where the runner finds it, so you choose when to update. Ask your agent:

> Run `npx -y alignfirst setup guide pin`. Pin AlignFirst and AlignDev globally.

## Usage

In a coding agent, start a session in your project and invoke `/aligndev` in Claude Code or Antigravity, `$aligndev` in Codex, or `/skill:aligndev` in Pi. On OpenClaw, write to the bot in its channel: each task gets its own thread.

Then say what you want, the way you would to a developer on your team. The assistant isolates each task in its own workspace and hands the coding to an AI coding agent, which follows the AlignFirst protocols: specify, plan, implement. It reads the agent's work, tests it, asks you what only you can decide, and opens the pull request.

A session started on a ticket branch works on that ticket in place. Started on `main`, it drives several tasks, each in its own worktree.
