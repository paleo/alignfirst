---
title: Workspace Registries and Cleanup
summary: The shared state of the workspace kernel, the claims that guard it across processes, and the cleanup of a workspace.
read_when:
  - changing a workspace registry file, the registry lock or runtime storage
  - changing `workspace teardown`, `remove` or `prune`
  - debugging a registry inconsistency, a stuck claim or a leaked resource
---

# Workspace Registries and Cleanup

Every worktree of a repository shares one registry directory. Several CLI processes read and write it at once: callers, detached finalizers, stop children and watchdogs. This document covers how they stay consistent. [Workspace Package Architecture](workspace-architecture.md) maps the package.

## Storage

`resolveWorkspaceStorage(selection, target)` ([`storage.ts`](../packages/workspace/src/storage.ts)) computes the addresses of one target. It checks no ownership and writes nothing.

| Placement | Registry directory | Runtime directory of a worktree | Kernel-owned paths |
| --- | --- | --- | --- |
| Project | `<main>/.data/workspace-registry`, linked from each linked worktree | `<worktree>/.data` | `.data/logs/`, `.data/workspace-registry/` |
| Companion | `<companion>/.data/workspace-registry` | `<companion>/.data/worktrees/<basename>-<path digest>` | The whole `<companion>/.data` |

The project owns the rest of a checkout's `.data`. [Companion Directories](companion-directories.md) covers the companion placement.

A base whose only registry is `.local-wt/workspace-registry` stays on the legacy `.local-wt` runtime, owned whole by the kernel. A linked worktree follows its main worktree. `npx -y alignfirst setup guide upgrade-data-dir` converts a clone.

Addresses resolve for the target, never for the caller. A stop child or an orphan purge therefore writes the target's logs (`runtimeDirForTarget`).

## Registry files

| File | Holds | Schema in |
| --- | --- | --- |
| `workspaces.json` | The storage owner; one entry per prepared worktree, keyed by registered name; the companion runtime owners | `workspaces.ts` |
| `dev-servers.json` | One run per worktree, with its spawn PIDs | `dev-servers-registry.ts` |
| `dev-startups.json` | The startup claims | `startup-registry.ts` |
| `workspaces.lock` | The lock of the three files | `registry-lock.ts` |

The schemas are strict, and a reader rejects an unknown version without conversion. A new optional field therefore makes an older CLI reject the file in every worktree that shares the registry. Older state goes through [the upgrade runbook](upgrading-multi-stack-workspaces.md).

The storage owner in `workspaces.json` names the placement, the main worktree and the registry directory. A reader validates it before it interprets either sidecar, and the first locked mutation writes it before any effect.

A registered name is opaque and stable (`allocateWorkspaceName`), and resources named after the workspace use it. When the main worktree's basename changes, the next locked write re-keys its entry. It also drops `devSetupAt` and `runFilesWrittenWith`, since resources named after the old name are not reused.

## Registry lock

`workspaces.lock` serializes every read-modify-write of the three files (`updateWorkspaces`, `updateDevServers`). A mutation reads fresh state after it acquires the lock. Callers never nest it.

A read-only lookup takes no lock: a write renames a complete temporary file over the registry. The handling of a stale lock, and the overlap window it accepts, are commented in `registry-lock.ts`.

The lock never spans a hook, a Git command, a child process or a process wait. It does span the listen probes of the [port allocation](workspace-dev-server.md#ports), and the companion-registry lock of a [registration that moves the storage](companion-directories.md#registry-writes). The admission callback of the host also runs under it, and only reads.

Long work therefore holds a claim instead of the lock.

## Ownership claims

| Claim | Stored in | Taken by | Blocks |
| --- | --- | --- | --- |
| `preparationOwner` | The workspace entry | `workspace setup`, then adopted by `__finalize` | A second setup, startup, explicit `dev setup`, cleanup |
| Startup owner | `dev-startups.json` | A real start, an explicit `dev setup` | Preparation, a second start, cleanup |
| `cleanupOwner` | The workspace entry | `teardown`, `remove`, `prune` | A second cleaner |
| `cleanupPending` (workspace) | The workspace entry | The cleaner, beside `cleanupOwner` | Setup, dev setup, startup, until a cleanup succeeds |
| `cleanupPending` (run) | The `dev-servers.json` run | Every stop path | A fresh start on that path, the pruning of the record |
| `deletionClaim` | The companion runtime owner | `remove`, `prune` | A second disposal |

Each claim follows the same rules:

- It is published under the lock, before any effect. The work then runs outside the lock.
- Settlement re-reads under the lock, and acts only when the captured identity still matches. That identity is the token, plus the registration's `createdAt`, name and recipe, the runtime generation or the run's `instanceId`. A stale owner never releases a replacement's resources.
- A claim whose PID is alive never expires by age.

A dead holder is handled per claim:

| Claim | When its holder is dead |
| --- | --- |
| Preparation | Setup refuses; a cleanup recovers it. |
| Startup | The next start replaces it; a cleanup recovers it. |
| Cleanup | Explicit recovery: its stop or purge subprocesses can outlive the CLI. |
| Deletion | The next disposal replaces it. |

Preparation and startup exclude each other under the lock. `registerWorkspace` refuses any startup claim, and `claimStartup` refuses any preparation claim.

## Companion runtime owners

With companion placement, `runtimeOwners` tracks each runtime directory through its life ([`runtime-ownership.ts`](../packages/workspace/src/runtime-ownership.ts)). Project placement keeps it empty.

```mermaid
stateDiagram-v2
  [*] --> active: setup or dev setup claims it
  active --> retained: teardown
  active --> deletionPending: remove or prune
  retained --> active: re-adoption, new generation
  retained --> deletionPending: prune or remove of a runtime-only orphan
  deletionPending --> [*]: directory deleted
```

Entering `active` draws a new generation. A cleanup captures it, so a stale cleaner never disposes of a re-adopted runtime. Disposal deletes the directory outside the lock, and only once the checkout is gone. A failed disposal keeps `deletionPending` for a retry, and releases only its own claim.

## Cleanup

`teardown`, `remove` and `prune` share `cleanupTarget` ([`workspace.ts`](../packages/workspace/src/workspace.ts)). The guarantees of each command are in `npx -y alignfirst workspace --guide`.

1. **Claim.** Under the lock, verify the captured registration, then publish `cleanupOwner` and `cleanupPending`. Recover a dead preparation or startup claim; a live one refuses, even when the checkout is gone.
2. **Stop.** In an existing target with a recorded run, run a `dev down --retain-cleanup` child. Then stop any recorded PID still alive. A stop failure fails the cleanup, after that fallback.
3. **Purge.** Run the target's purge recipe. For a missing target with a manifest recipe, run main's recipe from main, with the missing target's identity. When that recipe declares no purge, release the target and report the skipped purge on stderr.
4. **Settle.** Under the lock, remove the run record, then the workspace entry. With companion placement, the runtime becomes `retained` for `teardown`, `deletionPending` otherwise.
5. **Delete.** `remove` deletes the Git worktree, then disposes of the runtime. `prune` disposes of the runtime, then runs `git worktree prune`.

A failure or a cancellation awaits the owned work, then releases only `cleanupOwner`. `cleanupPending` stays, with the recipe and the retry evidence. A successful `dev down` cannot clear it: only a cleanup that completes both stop and purge can.

An abrupt death leaves `cleanupOwner` in place, and every later cleaner refuses, even with `--force`. The recovery procedure is in "Cleanup" of `npx -y alignfirst setup guide workspace`.

The registry stores no teardown state. A purge recipe finds its resources by the workspace name, the contract of "Teardown by name" in the same topic.

## Orphans

A workspace is orphaned when its checkout disappears outside `workspace remove`. Its entry and its run record survive, and its detached spawn PIDs can outlive the directory.

`workspace list` keeps every orphan identity, and cleans nothing. `workspace prune` runs the cleanup above for each orphan, with main's recipe. It also disposes of runtime-only orphans: a torn-down companion runtime whose checkout an external tool deleted.

A fresh path check refuses an orphan whose checkout reappeared. A failure lets the other orphans proceed, then suppresses the JSON result and `git worktree prune`.
