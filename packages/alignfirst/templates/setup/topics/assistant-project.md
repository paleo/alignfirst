# Prepare a Project for an Assistant

An assistant coordinates the conversation and delegates coding to a coding agent through `{{CMD}} code`. Before any ticket, request capture or coding effect, the project meets the contract below.

## The Contract

1. **Context bootstrap and configuration.** The canonical context bootstrap is the first `##` section of `AGENTS.md` or `CLAUDE.md`, after the title and introduction. A selected `alignfirst.json` or `alignfirst.jsonc` with `schemaVersion: 1` is required for an assistant-managed project. Run `{{CMD}} setup init` and follow `{{CMD}} setup guide protocols`. A companion-only project places its selected instructions and settings outside the repository.
2. **Work files.** Effective plans are usable and untracked by the product repository. A separate work-files repository may track them. When plans are missing or project-tracked, follow the separately authorized `{{CMD}} assistant guide work-files-setup` before any ticket reservation, request capture or coding effect. Preserve old history without unsolicited copying. See `{{CMD}} setup guide work-files` for a work-files repository.
3. **Documentation.** The project has Docmap and meaningful docs. When `docs/` is absent and documentation is part of the preparation, follow `{{CMD}} setup guide docmap-bootstrap`.
4. **Workspace.** Every stack is prepared through `{{CMD}} workspace`, with or without a recipe. Without `workspace` or `devServer`, setup is protocol-ready and performs no install, build or start; document the separate stack commands. Prepare effective plans and the selected runtime storage first. Only project-local runtime requires ignored, untracked `.data/logs/` and `.data/workspace-registry/`, through a single `.data` ignore rule. A companion runtime needs no checkout runtime directory or exclusions. See `{{CMD}} setup guide workspace`.
5. **Runtime requirements.** They are confirmed. A Node project's `.nvmrc`, `.node-version` or `engines.node` is honored. Without a declaration, use the current Node LTS unless the project's requirements say otherwise. Python and other runtimes keep their documented tools. Running the CLI through Node or Bun does not change project commands.
6. **Assistant guide.** The project has an assistant guide, `ASSISTANTS.md`. See "The Assistant Guide" below.
7. **Inventory.** `{{CMD}} project doctor` passes after the configuration and recipe are written, and before workspace setup. It scans `project.root` of `~/.alignfirst/settings.json`, else the working directory; `--root <path>` scans another root. A port range belongs solely in `devServer.ports`. `{{CMD}} project free-ports --size <n> --within <first>..<last>` looks up a free block inside the bounds that the deployment's or the team's instructions give.

## The Assistant Guide

The assistant guide is the project-specific entry point of an assistant session: `ASSISTANTS.md`, at the root of the project or of its companion directory.

It is titled `# Assistant Guide`. It contains the confirmed daily development commands, especially build and test, and the project-specific guidance needed to use them. It lists relevant project constraints. It links to the most important documentation when that helps the assistant begin work; keep this selection short. When these details are undecided, the title alone is sufficient. Omit generic AlignFirst explanations, full documentation indexes, status filler and verification lists for the setup itself. Detailed project documentation belongs in `docs/`, discovered through Docmap.

Local installation goes in the README, with public URLs when services exist. Tool-specific lifecycle hooks stay in the tool's configuration.

The guide is optional. Run `{{CMD}} assistant-instructions` from the selected worktree to read it. The command prints the project guidance, the assistant settings and the dispatcher settings, then the guide in an `<assistant-instructions scope="project">` block that carries its absolute path. A missing or blank guide leaves the guidance alone. A guide path that a symbolic link leads out of its root makes the command fail, even before the file exists.

The deprecated `assistantInstructionsFile` property of `alignfirst.json` names a guide under another name. To remove it, follow "Rename the Assistant Guide" in `{{CMD}} setup guide upgrade`.

To find the file to edit or create, including under companion placement, read `locations.assistantInstructionsFile` in `{{CMD}} config --json`.

Keep the assistant guide distinct from the coding agent's `AGENTS.md` or companion context. Do not copy entire documents between them.

## Assistant Settings

The `assistant` section of `alignfirst.json` holds the settings of an assistant that works in the project. Its property `newTicket` tells the assistant what to do when work that needs a ticket arrives without one and the user said nothing about it. The user's words win over it: a ticket ID, a request to create a ticket, or a request without a ticket.

| Value | Meaning |
| --- | --- |
| `ask` (default) | Ask the user. With access to the tracker, offer to create the ticket there |
| `tracker` | Create the ticket in the tracker. Without access to the tracker, ask the user for the ticket ID |
| `side` | Reserve a side ticket: a ticket outside the tracker |

```json
"assistant": {
  "newTicket": "tracker"
}
```

The section rejects unknown properties. `{{CMD}} assistant context` prints the instruction of the mode, in every project:

```text
# Assistant Settings

Work without a ticket: create the ticket in the tracker. Without access to the tracker, ask the user for the ticket ID.
```

## Dispatcher Settings

A dispatcher hands tickets to assistants, each on a ticket of its own, and tracks them. It is configured in its start place: the project where it starts, whatever the project of a ticket. The `dispatcher` section of the start place's `alignfirst.json` holds its settings, and the start place's assistant guide holds its policies. A dispatcher reads both in the main worktree of the start place. The project of a ticket keeps only its Git and ticket conventions: branches, commits, ticket ID pattern, merge method, CI.

```json
"dispatcher": {
  "questionChannel": "Ask in a comment on the ticket. Tag the ticket writer.",
  "ticketProject": "The Linear project of a ticket names its repository.",
  "specRequest": "Add the label `NEED_SPEC`.",
  "specReady": "The label `NEED_SPEC` is removed.",
  "maxParallelAssistants": 2,
  "autoMerge": false
}
```

| Property | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `dispatcher` | object | no | none | Settings of a dispatcher started in this project. Without it, no dispatcher starts here. |
| `dispatcher.specRequest` | non-blank string | yes | — | What the dispatcher does on a ticket to request a spec. |
| `dispatcher.specReady` | non-blank string | yes | — | The condition, readable on the ticket, that tells that the spec is ready or that the ticket may go without one. |
| `dispatcher.questionChannel` | non-blank string | no | none | How the dispatcher asks the user a question. Without it, the dispatcher comments on the ticket. |
| `dispatcher.ticketProject` | non-blank string | no | none | How to find the project of a ticket. Without it, every ticket belongs to the start place. |
| `dispatcher.maxParallelAssistants` | integer ≥ 1 | no | no limit | The most assistants running at the same time. |
| `dispatcher.autoMerge` | boolean | no | `false` | Whether the dispatcher merges a PR/MR that raises no orange flag. |

The section rejects unknown properties.

Each ticket in progress runs its own assistant and coding agents on the machine. When writing the section, recommend that the user set `maxParallelAssistants`, and write `2` when the user gives no value.

The dispatcher requests a spec for a ticket that leaves a decision open, then dispatches the ticket once `specReady` holds. The sample above gates by label. A gate by status:

```json
"specRequest": "Move the ticket to the status `Needs spec`.",
"specReady": "The ticket is back in the status `Todo`."
```

A non-interactive assistant is started by `{{CMD}} assistant new`, and nobody answers during its run. It leaves its questions in its report. The dispatcher asks them on the ticket board: as `dispatcher.questionChannel` says, or in a comment on the ticket without it.

`{{CMD}} assistant context` prints the settings in a section that only a dispatcher uses:

```text
# Dispatcher Settings

QUESTION_CHANNEL: Ask in a comment on the ticket. Tag the ticket writer.
TICKET_PROJECT: The Linear project of a ticket names its repository.
SPEC_REQUEST: Add the label `NEED_SPEC`.
SPEC_READY: The label `NEED_SPEC` is removed.

Instructions for the dispatcher:

- Run at most 2 assistants in parallel.
- Do not merge a PR/MR yourself, unless the user asks you to.
```

The line of a missing `questionChannel` or `ticketProject` reads `none.`. Without `maxParallelAssistants`, the first instruction is absent. With `autoMerge: true`, the second reads `Merge a finished PR/MR yourself when it raises no orange flag.` Without a `dispatcher` section, the settings section holds one line, `Dispatcher: not configured. You can't dispatch tickets.`, and `{{CMD}} assistant new --dispatcher` fails.

Policies stay prose in the assistant guide of the start place:

- **Ready ticket** — when it differs from the default: To do, unassigned, in the current cycle or sprint, not blocked, and not waiting for its spec.
- **Tracker** — the statuses that stand for To do, In progress and code review, and the launcher of the tracker's CLI.
- **Deciders** — the people whose comments and reviews the dispatcher takes as the user's, when they differ from the default: write access to the tracker, or to the repository of a PR/MR.
- **Question ticket** — the assignee of the ticket that the dispatcher opens for a question no ticket can carry.
- **Orange flags** — the start place's criteria, added to the defaults: a complexity increase, a non-trivial change of the database schema, a non-trivial change of a public API or interface. They apply to every ticket, whatever its project.

## Boundaries

Assistant preparation skips command-skill installation and global bootstrap changes unless they are separately requested.

Companion-only preparation follows the authorization and location checks of `{{CMD}} setup guide companion`, including its rules for changing placement.

Native coding-agent permissions are unchanged. Coding delegation and its native permissions stay separate from workspace preparation; a shared symlink grants no sandbox access. Explicit shared directories, project commands and Git metadata remain writable. Report protected-path refusals rather than bypassing them.
