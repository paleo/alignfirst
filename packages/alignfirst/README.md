# alignfirst

The AlignFirst CLI provides collaborative software-development workflows, work files, documentation discovery, and the AlignFirst Assistant.

See the [product page](https://alignfirst.paroi.tech/skills) for a demonstration.

Supported systems: Linux and macOS, and Windows through WSL.

## Install

1. Install the CLI and the [agent skill commands](#agent-skill-commands):

   ```sh
   npx -y alignfirst install --with-command-skills
   ```

   Or install with Bun: `bunx --bun alignfirst install --with-command-skills`.

2. Restart your coding agent, then ask it in your project:

   > Run `alignfirst setup guide`. What can I set up?

The CLI installs itself under `~/.alignfirst/install/` and links `alignfirst` from a directory of your `PATH`, such as `~/.local/bin`. When that directory is missing from `PATH`, the command offers to add it to your shell profile. On native Windows, use WSL, or the [`npx` variant](#the-npx-variant) of the skills.

### Update and uninstall

The installed CLI updates itself and the skills in the background, once a day. To update now, or to remove the CLI and its skills:

```sh
alignfirst update
alignfirst uninstall
```

`uninstall` keeps your settings and data under `~/.alignfirst/`.

### Pin the version

By default, the installed CLI follows each release. A pin selects an exact release for a project or for the machine, so you choose when to update. Ask your agent:

> Run `alignfirst setup guide pin`. Pin AlignFirst in this project.

A pin covers the AlignFirst Assistant too: it runs through the same CLI.

## Agent skill commands

Ten agent skill stubs expose the CLI as commands in Claude Code, Codex, Pi, Antigravity and Grok Build. They call the installed CLI, and `alignfirst install --with-command-skills` installs them globally, in `~/.agents/skills/` with a link in each Claude directory. To manage them:

```sh
alignfirst skills install                  # install the ten commands, and update the installed skills
alignfirst skills update                   # update the installed skills, offline
alignfirst skills remove --skill <name>    # or --all
```

To add an optional skill, name it: `alignfirst skills install --skill alignfirst`. Add `--commands` to install the ten commands in the same call.

### The `npx` variant

Without the installed CLI, install the `npx` variant of the skills. They run `npx -y alignfirst`, with Node.js or Bun:

```sh
# Delete the "--yes" line to choose the agents interactively.
npx skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/npx \
  --yes --agent universal --agent claude-code \
  --global --skill alspec --skill alplan --skill al --skill almerge \
  --skill alreview --skill aldescription --skill alcatchup \
  --skill alcatchupaad --skill alcatchupspec --skill alassistant
```

## Protocols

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

To implement a plan, start a fresh agent context and ask it to execute the plan file.

AlignFirst stores the work files of a ticket, such as specifications, plans and summaries, in `.plans/<ticket-id>/`. It normally derives the ticket ID from the request or branch and asks when none is available. Files use a cycle letter and sequence number, such as `A1-spec.md` and `A2-plan.md`.

## AlignFirst Assistant

Autonomous software development. You say what you want; the assistant drives the coding agents and brings you the decisions. See the [product page](https://alignfirst.paroi.tech/assistant) for an overview.

The `assistant`, `code`, `feedback`, `project` and `watch` commands of the CLI serve the assistant: it runs them for you. The assistant store, `~/.alignfirst/assistant.store.sqlite`, keeps the model lists, the quota readings, the feedback and the state of the dispatchers. It needs Node.js 22.13 or later, or Bun.

### In a Coding Agent

A Claude Code, Codex, Pi, Antigravity or Grok Build session becomes the assistant through the `alassistant` skill, installed with the command skills. Restart the agent after installation, then open a session in your project and ask:

> Run `alignfirst setup guide coding-agent-assistant` and prepare this project for the AlignFirst Assistant.

Invoke `/alassistant` in Claude Code, Antigravity or Grok Build, `$alassistant` in Codex, or `/skill:alassistant` in Pi.

### As an OpenClaw Bot

The assistant runs on a server, under its own name in Slack or Discord. Install the setup skill for the coding agent that will prepare the deployment:

```sh
# Delete the "--yes" line to choose the agents interactively.
npx skills add https://github.com/paleo/alignfirst \
  --yes --agent universal --agent claude-code \
  --global --skill alignfirst-openclaw-setup
```

Then ask that agent:

> Create an AlignFirst Assistant on OpenClaw.

On OpenClaw, write to the bot in its channel: each task gets its own thread.

### Working with the Assistant

Say what you want, the way you would to a developer on your team. The assistant isolates each task in its own workspace and hands the coding to an AI coding agent, which follows the AlignFirst protocols: specify, plan, implement. It reads the agent's work, tests it, asks you what only you can decide, and opens the pull request.

A session started on a ticket branch works on that ticket in place. Started on `main`, it drives several tasks, each in its own worktree.

The assistant waits on a ticket, a pull request or its CI through a watch, which wakes it when something changes.

### The Dispatcher

A dispatcher works on several tickets at once: a list, the children of an epic or the ready tickets of the tracker. It hands each ticket to an assistant of its own, tracks them, and relays your answers and reviews. Each assistant carries its ticket to a pull request without you in its conversation. The dispatcher asks you on the ticket board, and can dispatch tickets of several projects from the repository where it starts.

It claims a ticket before its assistant starts, and moves it to review once the pull request is ready. By default, it merges only on your request.

Start it in the project with `alignfirst dispatcher run --message "<your request>"`, which supervises it in the foreground. Without a message, its scope is the tracker. In a terminal, outside any coding agent, add `--profile <name>`: the profile of `~/.alignfirst/settings.json` that the dispatcher runs on. The dispatcher and its assistants run on any coding agent but Codex. The project needs a `dispatcher` section in its `alignfirst.json`: see `alignfirst setup guide assistant-project`.

While it runs, `alignfirst dispatcher status` shows its tickets and its assistants, and `alignfirst dispatcher send` gives it a message. The run retries a failed turn, and waits out a usage limit: the dispatcher and its assistants restart by themselves once the limit is lifted.

The run ends when its scope is done, or when you stop it with `alignfirst dispatcher stop`. A closed terminal stops it too, even under `nohup`, so a long run belongs in a service, such as a systemd unit with `--profile`, or in `tmux`. The next `dispatcher run` continues a stopped one.

## Set up a project (with your agent)

Ask your agent:

```text
Run `npx -y alignfirst setup guide`. What can I set up?
```

The guide installs the selected components and configures the repository.

## Companion directories

A companion directory holds a project's AlignFirst files (`alignfirst.json`/`.jsonc`, `.plans`, `docs`, project instructions) outside its repository.

Ask your agent:

```text
Run `npx -y alignfirst setup guide`. Use a companion directory, no footprint please.
```

### Loading the AlignFirst context

If you can't edit the project's `AGENTS.md` file, add an AlignFirst section to your global agent instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or the equivalent). When the project's companion registration has `defaultLocation: "companion"`, `alignfirst setup instructions` prints that section with the project's path.

### Diagnostics

Run:

```sh
alignfirst doctor
```

## CLI commands

- `install` — Install the CLI, or add a release with `install <version>`.
- `update` — Install the latest release now.
- `uninstall` — Remove the installed CLI and its skills.
- `skills` — Install, update or remove the agent skills.
- `guide` — Print an AlignFirst protocol.
- `ticket` — Resolve a ticket directory, load its history (`--catchup`, plans excluded), or get its next file.
- `sync` — Synchronize the work files with the work-files repository.
- `plans` — Link `.plans` to the work-files repository, check the effective work files (`plans check`, with `--json` for a machine-readable report), or archive tickets.
- `docmap` — Browse project documentation.
- `conventions` — Print the effective project conventions.
- `context` — Print project conventions, the documentation map and protocol aliases.
- `setup` — Print the setup guide or a topic (`setup guide [<topic>]`), report the project's AlignFirst state (`setup status`), adopt the protocols (`setup init`), or check or write the bootstrap section (`setup instructions`).
- `companion register` — Register the current project in the companion registry. `--dir` sets its companion directory; `--create-dir` also creates it. `--default-location` sets the registration's default location; `--item <name>=<location>` sets one item and is repeatable.
- `companion unregister` — Remove the current project from the companion registry. `--remove-dir` also removes its companion directory.
- `config` — Report the effective project configuration, the companion directory and the location of each AlignFirst file.
- `doctor` — Diagnose an AlignFirst setup.
- `workspace` — Create/adopt, list, inspect, wait for, teardown, remove or prune workspaces. `workspace --guide` describes effective capabilities.
- `dev` — Prepare declared ports/run files/infrastructure and start, stop or inspect managed services.
- `watch` — Wait for a change on an issue, an issue list, a PR/MR or the output of a command.
- `assistant guide` — Print the AlignFirst Assistant's entry guide, or the guide of a topic.
- `assistant context` — Print the project conventions, the workspace guidance and the project's assistant instructions.
- `assistant new` — Start a non-interactive assistant: nobody answers during its run, and its final message is its report.
- `assistant resume` — Continue a non-interactive assistant with a new message.
- `assistant status` — Read the durable record of an assistant run.
- `assistant tree` — Show the running assistants that a session started, with their agents, watches and approximate memory.
- `dispatcher run` — Supervise the dispatcher of the project: it hands tickets to assistants and tracks them. A next run continues an interrupted one.
- `dispatcher stop` — Stop the dispatcher with its assistants.
- `dispatcher status` — Show the dispatcher's session, tickets, assistants and pending events.
- `dispatcher send` — Send a message to the dispatcher.
- `dispatcher stats` — Print the tickets, the turns and the resumes of each dispatcher session.
- `dispatcher logs` — Show what happened in a dispatcher session.
- `code` — Start, resume and track the coding-agent sessions the assistant delegates to; report quotas and models.
- `feedback` — Record what surprised the assistants in AlignFirst, a project's setup or the machine, and list, escalate or dismiss it.
- `project` — List the host's projects and report their status, issues and ports.

Run `alignfirst --help` for command usage or `alignfirst guide` to choose a protocol. `alignfirst guide <protocol>` prints the selected protocol followed by the ticket directory and work file rules. Add `--protocol-only` when those rules are already in context.

## The `alignfirst` skill (optional)

Install the `alignfirst` skill when a project's `AGENTS.md` does not run `alignfirst context`; it lets the agent recognize a protocol named in prose:

```sh
alignfirst skills install --skill alignfirst
```

## Upgrade from v1, v2, v3, or v4

[Install the CLI](#install), then ask your agent:

```text
Run `npx -y alignfirst setup guide`. Upgrade AlignFirst in this project.
```

## License

CC0 1.0 Universal.
