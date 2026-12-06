# alignfirst

The AlignFirst CLI provides collaborative software-development workflows, work files, and documentation discovery.

See the [product page](https://alignfirst.paroi.tech/skills) for a demonstration.

Supported systems: Linux and macOS, and Windows through WSL.

## Agent skill commands

Nine agent skill stubs expose the CLI as commands in Claude Code, Codex, Pi, Antigravity, GitHub Copilot, and Cursor. They run with Node.js or Bun. Install them globally:

```sh
npx skills add https://github.com/paleo/alignfirst --global \
  --skill alspec --skill alplan --skill al --skill almerge \
  --skill alreview --skill aldescription --skill alcatchup \
  --skill alcatchupaad --skill alcatchupspec
```

<details>
<summary>With Bun</summary>

```sh
bunx --bun skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/bun --global \
  --skill alspec --skill alplan --skill al --skill almerge \
  --skill alreview --skill aldescription --skill alcatchup \
  --skill alcatchupaad --skill alcatchupspec
```

</details>

### Why you are protected despite the Snyk red flags

On skills.sh, Snyk randomly flags some of these skills because they run an unpinned package through `npx -y`. Our skills are stubs, and the instructions come from the npm package. The red flags from Snyk are new. I'm going to wait before bringing out the heavy artillery because right now Snyk's audits aren't consistent, maybe it'll pass.

GitHub Actions builds and signs every stable release, and npm certifies the source commit it was built from. Anyone can audit the exact code of a release: the **Provenance** box of its [npm page](https://www.npmjs.com/package/alignfirst) shows it.

### Pin the version

By default, the runner follows each release. A pin installs an exact version where the runner finds it, so you choose when to update. Ask your agent:

> Run `npx -y alignfirst setup guide pin`. Pin AlignFirst in this project.

## Protocols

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

To implement a plan, start a fresh agent context and ask it to execute the plan file.

AlignFirst stores the work files of a ticket, such as specifications, plans and summaries, in `.plans/<ticket-id>/`. It normally derives the ticket ID from the request or branch and asks when none is available. Files use a cycle letter and sequence number, such as `A1-spec.md` and `A2-plan.md`.

## Set up a project (with your agent)

Ask your agent:

```text
Run `npx -y alignfirst setup`. What AlignFirst tooling could we add in this project?
```

The guide installs the selected components and configures the repository.

## Companion directories

A companion directory holds a project's AlignFirst files (`alignfirst.json`/`.jsonc`, `.plans`, `docs`, project instructions) outside its repository.

Ask your agent:

```text
Run `npx -y alignfirst setup`. Use a companion directory, no footprint please.
```

### Loading the AlignFirst context

If you can't edit the project's `AGENTS.md` file, add an AlignFirst section to your global agent instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or the equivalent). When the project's companion registration has `defaultLocation: "companion"`, `npx -y alignfirst setup instructions` prints that section with the project's path.

### Diagnostics

Run:

```sh
npx alignfirst doctor
```

## CLI commands

- `guide` — Print an AlignFirst protocol.
- `ticket` — Resolve a ticket directory, load its history (`--catchup`, plans excluded), or get its next file.
- `sync` — Synchronize the work files with the work-files repository.
- `plans` — Link `.plans` to the work-files repository, check the effective work files (`plans check`, with `--json` for a machine-readable report), or archive tickets.
- `docmap` — Browse project documentation.
- `conventions` — Print the effective project conventions.
- `context` — Print project conventions, the documentation map and protocol aliases.
- `setup` — Report the project's AlignFirst state and print the setup guide. `setup guide <topic>` prints a topic, `setup init` adopts the protocols, `setup instructions` checks or writes the bootstrap section.
- `companion register` — Register the current project in the companion registry. `--dir` sets its companion directory; `--create-dir` also creates it. `--default-location` sets the registration's default location; `--item <name>=<location>` sets one item and is repeatable.
- `companion unregister` — Remove the current project from the companion registry. `--remove-dir` also removes its companion directory.
- `config` — Report the effective project configuration, the companion directory and the location of each AlignFirst file.
- `assistant-instructions` — Print project guidance and the project's assistant guide.
- `doctor` — Diagnose an AlignFirst setup.
- `workspace` — Create/adopt, list, inspect, wait for, teardown, remove or prune workspaces. `workspace --guide` describes effective capabilities.
- `dev` — Prepare declared ports/run files/infrastructure and start, stop or inspect managed services.

Run `alignfirst --help` for command usage or `alignfirst guide` to choose a protocol. `alignfirst guide <protocol>` prints the selected protocol followed by the ticket directory and work file rules. Add `--protocol-only` when those rules are already in context.

## The `alignfirst` skill (optional)

Install the `alignfirst` skill when a project's `AGENTS.md` does not run `npx alignfirst context`; it lets the agent recognize a protocol named in prose:

```sh
npx skills add https://github.com/paleo/alignfirst --global --skill alignfirst
```

<details>
<summary>With Bun</summary>

```sh
bunx --bun skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/bun --global --skill alignfirst
```

</details>

## Upgrade from v1, v2, or v3

Ask your agent:

```text
Run `npx -y alignfirst setup`. Upgrade AlignFirst in this project.
```

## License

CC0 1.0 Universal.
