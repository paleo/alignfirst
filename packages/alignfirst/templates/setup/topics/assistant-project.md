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

The guide is optional. Run `{{CMD}} assistant context` from the selected worktree to read it. The command prints the project guidance, the assistant settings, the tracker if configured, the dispatcher settings for a dispatcher, then the guide in an `<assistant-instructions scope="project">` block that carries its absolute path. A missing or blank guide leaves the guidance alone. A guide path that a symbolic link leads out of its root makes the command fail, even before the file exists.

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

## Tracker

The `tracker` section of `alignfirst.json` gives every assistant what it needs to claim, watch or create a ticket.

```json
"tracker": {
  "platform": "linear",
  "cli": "linear-acme",
  "scope": "The team `ACME`.",
  "statuses": { "todo": "Backlog", "spec": "In Spec", "inProgress": "Doing", "review": "In Review" },
  "assignees": { "spec": "The creator of the ticket.", "review": "alice" }
}
```

| Property | Meaning |
| --- | --- |
| `platform` | Required: `github`, `gitlab`, `linear`, or any other name |
| `cli` | The launcher that replaces the platform's CLI, such as one that pins an account |
| `scope` | Where the tickets live on the platform, and what a reader must know before its first command |
| `statuses` | The names that stand for To do (`todo`), Spec (`spec`), In progress (`inProgress`) and review (`review`) |
| `assignees` | Who gets a ticket moved to Spec (`spec`), In progress (`inProgress`) or review (`review`): an account, or how to find it |

Spec is the stage that precedes the implementation: the spec or the discussion of a ticket, and their questions. Without `statuses.spec`, a claimed ticket moves to In progress. Without an entry of `assignees` for a status, a ticket moved to it goes to the account that moves it.

Every string is non-blank, and unknown properties are rejected. `{{CMD}} assistant context` prints the section, if any, to every assistant, under `# Tracker`.

An assistant that a dispatcher started reads the `# Tracker` section of the start place and the one of its ticket's project, while the dispatcher reads the first alone. When both projects hold a `tracker` section for one board, they must describe it alike.

## Dispatcher Settings

A dispatcher hands tickets to assistants, each on a ticket of its own, and tracks them. It is configured in its start place: the project where `{{CMD}} dispatcher run` starts it, whatever the project of a ticket. The `dispatcher` section of the start place's `alignfirst.json` holds all its settings and policies. A dispatcher reads it in the main worktree. The project of a ticket keeps only its Git and ticket conventions: branches, commits, ticket ID pattern, merge method, CI.

```json
"dispatcher": {
  "questionChannel": "Ask in a comment on the ticket. Tag the ticket writer.",
  "ticketProject": "The Linear project of a ticket names its repository.",
  "review": {
    "when": ["A change of the billing.", "A change of the permissions."],
    "approvals": 2
  },
  "instructions": ["Write your comments in French."],
  "maxParallelAssistants": 2
}
```

No property is required: an empty section lets a dispatcher start. Without the section, none starts. Every string and item is non-blank, and unknown properties are rejected.

| Property | Type | Default | Meaning |
| --- | --- | --- | --- |
| `questionChannel` | string | a comment on the ticket | How the dispatcher asks the user a question. A mention that it asks for goes on the comment that opens a thread |
| `ticketProject` | string | the start place | How to find the project of a ticket |
| `readyTicket` | string | To do, unassigned, in the current cycle or sprint, not blocked | When a ticket is ready |
| `questionTicket` | string | the tracker of the start place | Where the dispatcher opens the ticket of a question that no ticket can carry, and who gets it |
| `feedbackIssue` | string | no escalation | Where the dispatcher creates the issue of the pending feedback of its start place |
| `review.when` | `"always"` or list of strings | `"always"` | Which finished PR/MRs need a review: all of them, or those that meet one of the listed criteria, for every ticket, whatever its project. With an empty list, none needs one |
| `review.approvals` | integer ≥ 1 | the rules of the platform | The approvals that a PR/MR in review needs before the dispatcher tries to merge it. See "Who Can Influence the Work" below |
| `instructions` | list of strings | none | Any other instruction for the dispatcher |
| `maxParallelAssistants` | integer ≥ 1 | no limit | The most assistants running at the same time |
| `ownAccount` | boolean | `false` | Whether the accounts of the tracker's CLI and of the forge's CLI belong to the dispatcher |
| `maxContextTokens` | integer ≥ 1 | `200000` | The context size above which the next turn starts a fresh session |

The dispatcher merges a finished PR/MR that needs no review. One that needs a review waits: the dispatcher merges it once it has its approvals, its CI is green and no reviewer still requests changes.

- An approval counts for the latest commit. Without `approvals`, one approval lets the dispatcher try the merge, and the rules of the platform give the number.
- A reviewer who approves and also asks for something needs no further approval. The assistant carries out the request, and that approval and those that counted with it still count for the result. The request may be in the review, in a comment on the PR/MR or on the ticket, before or after the approval.
- A reviewer puts the request in the review, or posts it before approving: the dispatcher merges as soon as the approvals are there, and a later request may come after the merge. A reviewer who wants to see the change first requests changes, or comments without approving.
- A platform that dismisses stale approvals asks the reviewer to approve again after any fix: its rule applies on top.
- Where the platform only queues or schedules a merge, as a merge queue does, the ticket waits in review until the merge.
- A request of the user, such as "merge it", merges without the approvals. When the platform refuses that merge, the dispatcher answers with the refusal.
- A team that merges by itself says so in `instructions`, as in `"Do not merge a PR/MR yourself: the team merges."`

The list of `when` is complete: the dispatcher adds no criterion of its own. When writing the section, propose these to the user:

- More complexity: a new dependency, layer or abstraction, new coupling between modules, or a departure from the existing patterns.
- A non-trivial change of the database schema.
- A non-trivial change of a public API or interface. A backend for frontend and an internal interface are private.

Each ticket in progress runs its own assistant and coding agents on the machine. When writing the section, recommend that the user set `maxParallelAssistants`, and write `2` when the user gives no value.

The dispatcher acts on the board from the accounts of the tracker's CLI and of the forge's CLI, and `ownAccount` tells whose they are. By default, the dispatcher is a guest, as when it shares one of them with a person. It ends each of its comments with `— Dispatcher`, a signature that no setting changes, and a comment from its account without it may be the user's. With `true`, both accounts belong to the dispatcher: it signs no comment, and a comment from them is never the user's.

Nobody answers a non-interactive assistant during its run. It leaves its questions in its report. The dispatcher asks them on the ticket board, as `questionChannel` says.

`{{CMD}} assistant context` prints the section to a dispatcher session and to a caller outside any harness:

```text
# Dispatcher Settings

QUESTION_CHANNEL: Ask in a comment on the ticket. Tag the ticket writer.
TICKET_PROJECT: The Linear project of a ticket names its repository.
READY_TICKET: none.
QUESTION_TICKET: none.
FEEDBACK_ISSUE: none.

Review criteria:

- A change of the billing.
- A change of the permissions.

Instructions for the dispatcher:

- Run at most 2 assistants in parallel.
- A finished PR/MR needs a review when it meets a review criterion. A review takes 2 approvals.
- You are a guest on the account: end every comment you write with `— Dispatcher`. A comment from this account without that signature may be the user's.
- Write your comments in French.
```

## Who Can Influence the Work

An assistant reads the text and the comments of its ticket and of its PR/MR, and nothing checks their author. A dispatcher counts an approval whoever gives it, and tells who the user is from the context: nothing checks either one. Whoever can write there can influence the work. The protection lies outside AlignFirst:

- Keep the tracker private.
- Where an outsider can write on a repository, require the approvals in the rules of the platform. The platform then refuses a merge without a valid approval, whether an outsider's approval or an outsider's "merge it" triggered it. On a public GitHub repository, anyone can submit an approval: GitHub shows it, and does not count it toward the approvals that its own rules require.

No setting makes a public tracker safe. `readyTicket` bounds the tickets that a dispatcher picks up, for instance with a label that the team alone sets. An outsider can still comment on every ticket, and write the text of their own tickets. On GitHub and GitLab, locking the conversation of an issue or of a PR/MR closes its comments to outsiders.

## Boundaries

Assistant preparation skips command-skill installation and global bootstrap changes unless they are separately requested.

Companion-only preparation follows the authorization and location checks of `{{CMD}} setup guide companion`, including its rules for changing placement.

Native coding-agent permissions are unchanged. Coding delegation and its native permissions stay separate from workspace preparation; a shared symlink grants no sandbox access. Explicit shared directories, project commands and Git metadata remain writable. Report protected-path refusals rather than bypassing them.
