# Setup Guide

Run `{{CMD}} setup status` from the root of each project to set up. It is the inspection: rely on it instead of probing the repository for the same facts. Read a topic with `{{CMD}} setup guide <topic>` when the user's request reaches it, and read it before making the changes it covers.

## Routes

- Protocols or project conventions: `{{CMD}} setup guide protocols`.
- The installed CLI, its updates or its removal: `{{CMD}} setup guide install`.
- Global command skills: `{{CMD}} setup guide skills`.
- A fixed CLI version: `{{CMD}} setup guide pin`.
- A work-files repository shared by the team: `{{CMD}} setup guide work-files`.
- A repository that must stay untouched, or AlignFirst files kept outside it: `{{CMD}} setup guide companion`.
- Documentation: `{{CMD}} setup guide docmap`.
- Workspaces and dev servers, for any stack: `{{CMD}} setup guide workspace`.
- Paseo, when the `PASEO_AGENT_ID` environment variable is set or the user says they use Paseo: `{{CMD}} setup guide paseo`.
- A project an assistant will work on: `{{CMD}} setup guide assistant-project`.
- The AlignFirst Assistant: default to a coding agent and read `{{CMD}} setup guide coding-agent-assistant`.
- The settings file, its assistant profiles, models or quota: `{{CMD}} setup guide settings`.
- Only if the user explicitly mentions OpenClaw for the AlignFirst Assistant: install the `alignfirst-openclaw-setup` skill, then follow it:

  ```sh
  # Delete the "--yes" line to choose the agents interactively.
  {{SKILLS}} add https://github.com/paleo/alignfirst \
    --yes --agent universal --agent claude-code </dev/null \
    --global --skill alignfirst-openclaw-setup
  ```

- An upgrade, or any legacy signal in the status report: `{{CMD}} setup guide upgrade`. A legacy `.local-wt` runtime directory goes straight to `{{CMD}} setup guide upgrade-data-dir`.

## Topics

{{TOPICS}}

## Rules

- A specific request is served alone: install or upgrade only what the user named, without unrelated tools or the full menu. An open request follows "Answer an open request".
- Protocols, skills, Docmap and workspaces are adopted independently. Global skills, Docmap or a workspace alone do not opt the repository into the protocols.
- Require a clean working tree immediately before project mutations. Read-only discovery needs none.
- Obtain the user's approval before any global installation. A recommendation implies no global installation, no live registry mutation and no edit in an external repository.
- The skills require the installed CLI. `{{RUNNER_CMD}} install --with-skills` installs both, a global installation approved as such; without the flag, it installs the CLI alone. See `{{CMD}} setup guide install`.
- Install current stable packages and the current Node LTS. Inspect an installed package's declared runtime and peer compatibility before use.
- Honor the project's runtime and package manager. Translate application commands to the confirmed toolchain. Preserve the project's runtime requirements and the isolation between the system and the project.
- Review source and security changes before operator-controlled maintenance. An unversioned installation does not authorize unattended updates.
- A legacy signal in the status report routes to its upgrade topic before any other change. Legacy package scopes and wrappers are upgrade evidence, never a reason to keep the old kernel.

## Answer an open request

A request is open when the user names nothing to set up, such as "What can I set up?", or asks what to adopt. Base the answer on the `{{CMD}} setup status` report and the session's available skills. Present two parts, the project and the machine, as the report does. Each part opens with what failed, with its repair: an item or a line that reads `error:`, or names a `repair:`. It then names what the report shows as missing. A part is ready only when nothing failed and nothing is missing. Let the user choose any subset before any change.

When the `Git` item reads `not a repository`, say so and present the machine part only. The project part needs a session opened in a project. When the `Git` item reads `error:` and `project items skipped`, Git could not find the repository: report the error instead of the project part.

### The project

- Recommend the protocols and Docmap whatever the language.
- Workspace isolation is language-neutral. Preserve the project's existing commands by expressing them in the workspace recipe. Without a recipe, setup is protocol-ready.
- Propose converting existing workspace tooling. Never run an incompatible old wrapper against the new registries.
- Before offering a work-files repository, establish whether the team already has one. The status report shows only a linked clone.

### The machine

- Recommend the installed CLI first when the `CLI` item shows `install absent`. It starts without a package runner and updates itself. With `preferInstalled`, the runner form of the project files runs it too. Fall back to the package runner only on native Windows or when the user declines the installation.
- Recommend the default skills when the `Global skills` item shows them absent: the command skills, `alassistant` and `aldispatcher`, which `install --with-skills` brings. `{{CMD}} setup guide skills` describes them. A project prepared for an assistant gets no skills.
- When the `Assistant` item shows two or more coding agents on `PATH` and at least one has no profile, ask the user whether to configure the AlignFirst Assistant with all the detected agents. On approval, follow `{{CMD}} setup guide coding-agent-assistant`.
- When the `Assistant` item shows an invalid settings file or an ignored setting, propose the repair and follow `{{CMD}} setup guide settings`.
- When the `Companion registry` item reads `error:`, propose the repair and follow `{{CMD}} setup guide companion`.
- Without any of these signals, say that AlignFirst works with its defaults and needs no settings file. Propose `project.root`, `watch.judge` or a pin only on request.
