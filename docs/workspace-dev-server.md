---
title: Workspace Dev Server
summary: How the workspace kernel starts, watches and stops the dev services of a worktree, and allocates its ports.
read_when:
  - changing dev-server start, stop, foreground, eviction or maximum duration
  - changing port allocation
  - debugging an orphaned process or a dev-server that does not stop
---

# Workspace Dev Server

The dev commands share one start pipeline in [`dev-server.ts`](../packages/workspace/src/dev-server.ts). A foreground `dev` holds the terminal; `up` returns once the services are ready. The user-facing behavior is in `npx -y alignfirst workspace --guide`. The claims and the registry files are in [Workspace Registries and Cleanup](workspace-registries.md).

## Start pipeline

| Step | What happens |
| --- | --- |
| 1. Already running | `up` reports the running server and returns; a foreground `dev` attaches to it. `--restart` skips this step. |
| 2. Settings and admission | A real start resolves the concurrency cap and, through the host, the maximum duration. Admission checks the recipe, cleanup and readiness of the workspace. |
| 3. Startup claim | The worktree's claim in `dev-startups.json`, held until the end of the start. Under it, `--restart` stops the running server, so a refused restart leaves it running. |
| 4. Implicit `dev setup` | Ports, run files, then the `setup` hook when it has not succeeded yet |
| 5. Cap | At the cap, the start fails, or `--evict` stops the oldest live environments. |
| 6. Port check | A stale holder from this worktree is stopped; a foreign holder fails the start. |
| 7. Spawn | Services start in array order; then every spawn service awaits its ready log. |
| 8. Register | The run enters `dev-servers.json`; a time-limited run launches its watchdog. |

A start rewrites the existing run files only when their basis changed: the ports and the fingerprints of the declared inputs, stored as `runFilesWrittenWith` on the workspace entry. Otherwise a hand edit survives. `writeRunFiles` clears the basis before the batch and stores it after the last file, so the next start rewrites an interrupted batch. An explicit `dev setup` always rewrites.

Any failure from step 7 on rolls the start back. The rollback first marks the run `cleanupPending`, creating its record when registration was never reached. It then stops what started, with a fresh cancellation lifetime, and removes the record on success.

The registered run carries the startup claim's token as `instanceId`. A rollback or a cleanup compares it, so a stale owner never removes a replacement run.

The cap counts live environments of the repository, and the claims are per worktree. Two concurrent starts in two worktrees can therefore exceed the cap by one; the comment on `enforceCap` accepts it.

## Foreground sessions

A fresh foreground spawns its services detached, each in its own process group, and registers only their PIDs. The foreground process itself is in no registry, so nothing can signal it. It watches its spawn PIDs instead (`watchForExternalStop`).

| Event | Fresh foreground | Attached session |
| --- | --- | --- |
| CTRL+C during startup | Rollback, exit 130 | — |
| CTRL+C after startup | Full local stop, exit 0, or 1 on failure | Detach, exit 0; the server keeps running |
| Every spawn PID dead | Exit 0, no callback `stop()` | Exit 0 |

The attached session does not own the server, so it never stops it. A shared guard lets only the first event act.

## Liveness

A run is live while at least one of its spawn PIDs is alive. Pruning drops a dead run, unless it is `cleanupPending`. A failed stop thus keeps its record, which blocks a fresh start on the same path.

Liveness never sees a resource that a command service manages. A manual `kill` of a spawn PID leaves such a resource in place until a `stop` or a purge reaches it. A managed environment needs at least one spawn service for the same reason.

## Stop paths

| Path | Targets | Recipe that stops |
| --- | --- | --- |
| `dev down` (`stopLocal`) | This worktree | Its own |
| `dev down --all` (`stopAllRegistered`) | Every recorded run | Each target's, through `stopTarget` |
| Eviction (`evictOldest`) | The oldest live runs, by `startedAt` | Each target's, through `stopTarget` |
| Watchdog (`dev __expire`) | Its own run, at the deadline | Its own |
| Startup rollback | What started so far | Its own |
| Workspace cleanup | The target | Its own, through `dev down --retain-cleanup` |

`stopTarget` ([`target-stop.ts`](../packages/workspace/src/target-stop.ts)) launches a `dev down` child in the target worktree. A dev command whose target is its own worktree stops it in-process instead.

Every path follows the same order:

1. Mark the run `cleanupPending`, on a fresh unpruned read under the registry lock.
2. Stop the spawn process groups, then the command services, in reverse order. A failure is collected, and the remaining services are still attempted.
3. Remove the record only when every stop succeeded, and only when its `startedAt` and `instanceId` still match. Workspace cleanup keeps it until its purge succeeds.

`stopProcessGroup` signals the whole group, so it reaches the watchers that a dev server forks. A failed eviction prevents the replacement start. Two paths can stop the same run at once, such as `dev down` during the watchdog's stop: the kernel accepts that race.

`dev down` never purges. Destructive cleanup belongs to `workspace teardown`, `remove` and `prune`.

## Maximum duration

Only the AlignFirst host supplies `resolveMaxDurationMinutes`, read once per real start. `expiresAt` counts from readiness, while `startedAt` stays the spawn time to preserve the eviction order.

After registration, the start launches a detached `dev __expire --instance <instanceId>` child and waits for its `spawn` event only. A launch failure rolls the start back. The child skips the CLI version pin ([Companion Directories](companion-directories.md#cli-version-pin)).

The watchdog polls its captured PIDs without reading any file, and exits when none is alive. At the deadline, `claimDevServerStop` marks the run `cleanupPending` only when its `instanceId` still matches and no stop is underway. The watchdog then stops the run as `dev down` would; a failed stop leaves the run pending.

## Ports

`dev setup` allocates the ports inside a registry mutation, listen probes included, so two worktrees never pick the same port. The probe is a snapshot: the start-time port check catches a process that binds the port later. `reconcilePorts` ([`ports.ts`](../packages/workspace/src/ports.ts)) states the order of allocation.

Each worktree reads its own branch's configuration, so an older branch knows nothing of a newer pin or dedicated range. The registry closes most of that gap. Allocation skips every port stored on another entry, and a linked workspace drops a stored port that another entry also holds.

Two windows remain, and both are accepted:

- Before the main worktree's first `dev setup` after a pin, an older branch may allocate the pinned port. The main worktree takes it anyway, and the start-time check reports the collision until the linked workspace's next start.
- A new dedicated range moves no port of another workspace. Each workspace frees the ports it holds there under other names at its next `dev setup`, and an older branch can still take one. The exhaustion message of a dedicated range names this case.
