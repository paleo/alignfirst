---
title: Workspace Package Architecture
summary: The boundary between the AlignFirst host and the workspace kernel, its internal children, and the setup flow.
read_when:
  - onboarding to the @alignfirst/workspace codebase
  - changing `workspace setup`, its finalizer or the manifest adapter
---

# Workspace Package Architecture

`@alignfirst/workspace` is the kernel behind `alignfirst workspace` and `alignfirst dev`. Two guides address its users, and this document does not repeat them:

- `npx -y alignfirst setup guide workspace` ([template](../packages/alignfirst/templates/setup/topics/workspace.md)) — the recipe format, the script ABI and the consumer contract of cleanup;
- `npx -y alignfirst workspace --guide` ([template](../packages/workspace/templates/guide.md)) — the lifecycle commands and their guarantees.

Two more documents cover the kernel:

- [Workspace Dev Server](workspace-dev-server.md) — starting and stopping the dev services, ports;
- [Workspace Registries and Cleanup](workspace-registries.md) — the shared state, its ownership claims and the cleanup of a workspace.

## Host and kernel

The kernel discovers no configuration and reads no `process.argv`. The AlignFirst CLI is its host: `src/commands/workspace.ts` of the `alignfirst` package builds each operation and calls `runWorkspace` or `runDevServer`.

| Concern | Owner |
| --- | --- |
| Selecting and validating `alignfirst.json`, companion placement | Host ([Companion Directories](companion-directories.md)) |
| Loading the recipe of a given worktree (`WorkspaceHost.loadWorkspace`) | Host |
| Work-files and shared-directory protection, companion lifecycle admission | Host, through `WorkspaceHost` callbacks |
| SIGINT and SIGTERM, exit codes, JSON results | Host |
| Worktrees, registries, ports, run files, dev services, cleanup | Kernel |

`WorkspaceOperation` ([`operation.ts`](../packages/workspace/src/operation.ts)) carries the cwd, the environment, the output channels, the host callbacks and the installed CLI invocation. The host turns SIGINT and SIGTERM into an `AbortSignal`. A foreground `dev` is the exception: the kernel handles its signals, to tell an owned shutdown from a detach.

`WorkspaceOutput` keeps text and progress apart from the host's result channel. A JSON host routes all of them to stderr, so stdout holds one result document.

## Module map

| Concept | Files |
| --- | --- |
| Entry points | `workspace.ts` (`runWorkspace`), `dev-server.ts` (`runDevServer`), `cli.ts` (argument parsing) |
| Manifest seam | `manifest-adapter.ts`, `script-context.ts`, `command-executor.ts`, `server-descriptor.ts` |
| Worktrees and preparation | `worktree.ts`, `preparation.ts`, `file-entries.ts`, `file-destinations.ts`, `deletion-safety.ts` |
| Ports and run files | `ports.ts`, `dev-setup.ts`, `port-holder.ts` |
| Shared state | `workspaces.ts`, `dev-servers-registry.ts`, `startup-registry.ts`, `registry-lock.ts`, `registry-storage.ts`, `storage.ts` |
| Ownership claims | `preparation-ownership.ts`, `startup-ownership.ts`, `cleanup-ownership.ts`, `runtime-ownership.ts` |
| Read models | `inventory.ts`, `orphans.ts` |
| The `--guide` | `guide.ts` renders `templates/guide.md`; its header lists the tags |

All paths are under `packages/workspace/src/`, except the template.

## Manifest seam

The host hands the kernel the validated `workspace` and `devServer` sections. `adaptWorkspaceManifest` turns them into hooks and a dev-server configuration. The kernel calls these hooks without knowing that a manifest stands behind them.

A hook runs a project command through `command-executor.ts`, with the phase context that `script-context.ts` builds. Cancellation stops the command's process group, and the hook awaits its exit before it rejects. An installed-CLI child receives SIGTERM instead, and finishes its own cleanup.

Each target uses its own recipe: the branch checked out there defines its commands, cwd and ports. A target whose checkout is gone has no recipe, so its purge runs main's recipe with the missing target's identity.

The registry keeps where each target's manifest came from, the project or its companion directory. Every lifecycle step compares the selected manifest with that source (`assertWorkspaceRecipe`) and refuses a missing manifest or a change of placement; a change of extension, between `.json` and `.jsonc`, passes. The purge of a missing target therefore requires main to select its manifest from the same placement.

## Internal children

The kernel delegates some steps to a child process of the installed CLI, built by `installedCliCommand` ([`invocation.ts`](../packages/workspace/src/invocation.ts)). The child runs in the parent's release, never through a package runner ([CLI Installation](cli-installation.md#contract-between-releases)).

| Child | Launched by | Role |
| --- | --- | --- |
| `workspace __finalize` | `workspace setup` | Install and build, detached from the caller |
| `dev setup --from-finalize` | The finalizer, under `--full` | The dev step of the setup |
| `dev down` | Stop-all, eviction, cleanup | Stops a target with that target's recipe |
| `dev __expire --instance <id>` | A time-limited start | The maximum-duration watchdog, detached |
| `workspace remove <path>` | `remove` of the current worktree | Removes it from main, outside the deleted directory |

A child starts in its target worktree, so it loads that target's recipe. No callback crosses the process boundary: a caller without dev services can still stop a victim that has some.

## Setup flow

`workspace setup` creates or adopts the worktree synchronously. Install and build run in the detached finalizer, which streams to `<runtimeDir>/logs/workspace-setup.log`.

```mermaid
sequenceDiagram
  participant S as setup
  participant R as workspaces.json
  participant F as __finalize child
  participant D as dev setup child
  S->>R: register the entry with a preparationOwner {pid, token}
  S->>S: shared links, preSetup, seeded files, summary
  S->>F: spawn detached, with --preparation-token
  F->>R: adopt the token with its own PID
  F->>F: finalize steps, progress file
  opt --full
    F->>D: dev setup --from-finalize --preparation-token
    D-->>R: devSetupAt, or devSetupFailure
  end
  F->>R: settle ready or failed, drop the claim
  S-->>R: poll until ready or failed, unless detached
```

Without finalize steps, the caller settles the entry `ready` itself and spawns no child. A detached `--full` still spawns one for the dev step.

The preparation token hands the claim from the caller to the finalizer. Only its holder can settle the entry, and a missing or changed token fails before any effect.

A failure before the spawn settles a `pending` entry as `failed`, so a plain setup retries it. A `ready` entry stays ready: an already finalized main worktree whose `preSetup` refuses stays usable.

`ready` means the workspace's own setup succeeded. The dev step records its outcome in `devSetupAt` or `devSetupFailure`, and the next `dev setup` or start retries it. On an entry already `ready`, the finalizer skips, so the calling process runs the dev step after the wait.

Cancelling the waiter leaves the finalizer running: once spawned, it has its own cancellation lifetime.

The ticker cannot call into the detached finalizer, so they share `<runtimeDir>/logs/workspace-setup.progress`. The finalizer writes its current label there, and deletes it when it settles. A new setup deletes it when it truncates the log.
