---
title: Companion Directories
summary: How the CLI resolves the location of each AlignFirst file family, in the project or in its companion directory.
read_when:
  - changing the companion registry or how a file location resolves
  - changing `alignfirst config --json` or a reader of its report
---

# Companion Directories

A companion directory holds selected AlignFirst files outside a product repository. `alignfirst setup guide companion` is the user reference: the items, their selections, the registration and the safe change of placement. This document covers the model behind it, its invariants and its readers.

## Model

| Concept | Meaning |
| --- | --- |
| registry | `companions/registry.json` in the [AlignFirst home](alignfirst-home.md): one entry per project, keyed by the path of its main worktree |
| entry | A companion `dir`, an assistant `profile`, or both. A profile-only entry places no file. |
| item | A file family with one location. `ITEM_NAMES` in `src/project-layout.ts` holds the list. |
| selection | `project`, `companion` or `auto`: the item's own, else the entry's `defaultLocation`, else `auto` |
| selection origin | The source of a selection: `item`, `defaultLocation` or `builtin` |
| location | The absolute path of an item, its side and whether it exists (`ItemLocation`) |
| workspace storage | The registry and runtime directories of the workspace kernel, which the `workspaceRuntime` item places |

`src/project-layout.ts` owns the registry and the resolution:

```mermaid
flowchart LR
  cwd[Caller directory] --> root[Project root]
  cwd --> main[Main worktree]
  main --> entry[Registry entry]
  entry --> items[Companion and effective selections]
  root --> sel[Configuration selection]
  items --> sel
  sel --> layout[Layout: locations and workspace storage]
```

The project root is the top level of the current Git worktree, or the caller's directory outside Git. An entry matches only through the real path of the main worktree, so linked worktrees share it. Parent directories and Git remotes select nothing, by design. A moved repository therefore loses its companion until its key is edited.

Resolution has two stages, both cached on the command context. `configSelectionOf` locates the configuration file without reading it. `layoutOf` then reads and validates it, and completes the locations and the workspace storage. `forgetLayout` clears both after a change of the registry.

Resolution only reads. It creates no directory and never rewrites the registry or the configuration. The writers create the selected parents. An invalid registry fails every resolution. Unknown registry properties only warn, and a write merges into the raw entry, so they survive with the other entries.

The workspace storage paths belong to the kernel: see [Workspace Registries and Cleanup](workspace-registries.md#storage).

## Registry writes

`companion register` and `companion unregister` are the only writers. Their help states the rules on directories and their overlaps.

The companion-registry lock (`src/companion-registry-lock.ts`) spans reads and writes of the file system only, and no child process. It publishes a complete ownership token through a hard link. It never breaks a stale lock, whatever its age or recorded PID. Recovery is manual, and the timeout message gives its steps. The workspace runtime locks follow [their own rules](workspace-registries.md#registry-lock).

A process takes a runtime lock first, then the companion-registry lock, never the reverse:

- `register` nests the registry lock inside the runtime lock of the current storage, only when the new selection moves the workspace storage. It fails while that storage holds workspace resources or incomplete cleanup.
- `unregister` never holds both. It inspects the storage of the entry it claimed, and never resolves the caller's directory again.
- Workspace setup and start check their admission inside their runtime lock (`assertCompanionLifecycleAdmission`), and read the registry without its lock.

`unregister` serializes against the workspace lifecycle through a removal claim written in the registry, outside the removable directory:

```mermaid
sequenceDiagram
  participant U as unregister
  participant R as Registry (locked)
  participant W as Workspace storage
  U->>R: write removalClaim { pid, token }
  U->>W: inspect under the runtime lock
  Note over U,W: resources or incomplete cleanup refuse, even with --force
  U->>R: check the token, plan the removal
  U->>U: delete the directory, when authorized, outside locks
  U->>R: check the token, remove dir, items, defaultLocation and the claim
  Note over U,R: on any failure, the claim alone is removed
```

A live claim refuses a registration and a workspace admission. Admission also fails when the selection changed since the layout resolved. A claim whose process is dead is ignored. The directory goes before the registration, so a failed deletion leaves the selection in place for a retry. An entry that holds a profile keeps it.

## CLI version pin

`alignfirst setup guide pin` describes the project and machine pins. `assertPinnedVersion` (`src/cli-pin.ts`) reads the project pin raw from the selected file, between the two stages of the resolution. A configuration written for a newer release thus fails on its pin before its validation errors. A selection or parse failure yields no pin, and the command reports it later.

`PIN_EXEMPT_COMMANDS` and `PIN_EXEMPT_SUBCOMMANDS` of `src/cli.ts` list the calls that skip the check, with their reasons. A respawned child of the workspace kernel skips it too.

## Configuration report

`alignfirst config --json` prints the layout as a `ConfigReport` (`src/commands/config.ts`). It is the contract of every reader outside the process. A reader inside the process calls `readConfigReport` or `reportDirectory` instead of a subprocess. The report runs only Git, to find the repository and its main worktree, and no configured project command. It reads no inherited environment value itself and creates no storage.

`config --json <dir>...` reports several directories in one process. A failing directory yields an `error` entry, and the exit code stays 0. The project scan of `alignfirst project` reads these per-directory reports.

## Readers

| Reader | What it takes from the layout | Home |
| --- | --- | --- |
| `context`, `conventions`, `guide`, `ticket` | The settings, `.alignfirst-instructions/context.md`, the work-file paths | `src/commands/` |
| `plans`, `sync` | The effective plans and a separate session tree (`separateSessionTree`) | `src/plans/` |
| `docmap` | A `--root` for selected docs outside the caller's `docs/` | `src/commands/docmap.ts` |
| `code` | The plans gate, the companion as an extra folder of the coding agent | [Running the Agent](assistant-coding-sessions.md#running-the-agent) |
| `assistant context` | The assistant guide | [AlignFirst Assistant Architecture](assistant-architecture.md) |
| `project` | The per-directory reports | [Project Inventory](assistant-architecture.md#project-inventory) |
| `workspace`, `dev` | The configuration of each worktree, the workspace storage, the admission | [Workspace Architecture](workspace-architecture.md) |
| `doctor` | Stray keys, shared and nested companion directories | `src/commands/doctor.ts` |

The commands that use the work files pass the plans gate (`assertPlansGate` in `src/plans/layout.ts`), directly or through `resolvePlansMode`. Under the gate, the effective plans hold no file tracked by the product repository, even through a link. A linked worktree also resolves them to the same target and side as its main worktree.
