# @alignfirst/workspace

## 0.45.2

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.
- Updated dependencies [3c75f54]
  - @alignfirst/docmap@0.16.1

## 0.45.1

### Patch Changes

- 476a1a9: Fixed `companion register`, `companion unregister` and `workspace setup`, which ran Git while holding a registry lock.

## 0.45.0

### Minor Changes

- 3b463b9: To keep sharing `.local` between worktrees, list it in `workspace.sharedDirs`. It then follows the rules of any shared directory: `workspace setup` creates it in the main worktree when it is missing, and refuses it when it is tracked. When it is not listed, setup still links an untracked `.local` of the main worktree, with a warning. This implicit share ends with AlignFirst 1.0.

### Patch Changes

- Updated dependencies [3b463b9]
  - @alignfirst/docmap@0.16.0

## 0.44.1

### Patch Changes

- 924a508: `workspace remove` of the current worktree now prints `Now run: cd '<main worktree>'`, as its guide states. This hint and the one printed when the shell cannot start now quote the path for the shell, so a path with an apostrophe works.
- Updated dependencies [e5d2a19]
  - @alignfirst/docmap@0.15.0

## 0.44.0

### Minor Changes

- 5ff1c55: Added an optional maximum duration for dev servers, configured per project with `devServer.maxDurationMinutes` in `alignfirst.json` or machine-wide with `devServer.defaultMaxDurationMinutes` in `~/.alignfirst/settings.json`, stopping each run automatically at its deadline as `dev down` would.
- f120ea7: `installedCliCommand` starts the arguments of the respawned CLI with `RESPAWN_ARGUMENT`, so the respawn keeps the release of its parent.

### Patch Changes

- 7eb5c58: Fixed cleanup of deleted worktrees when the main manifest declares no `workspace.purge`.
- f120ea7: The workspace guide names the caller's own command form.
- Updated dependencies [f120ea7]
- Updated dependencies [f120ea7]
  - @alignfirst/docmap@0.14.0

## 0.43.1

### Patch Changes

- 89da091: A project-local workspace runtime is now ignored through a single `.data` rule, which `setup init` writes and the `upgrade-data-dir` topic puts in place of `.local-wt`. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`. `setup init` and the `setup` report count only ignore rules without a trailing slash, such as `.plans` or `.data`.

## 0.43.0

### Minor Changes

- fa0386f: Moved the workspace runtime directory to `.data`: in a checkout, the kernel owns only `.data/logs` and `.data/workspace-registry`, and the rest of `.data` belongs to the project. A clone that still holds `.local-wt/workspace-registry` stays on `.local-wt` until its manual upgrade.

## 0.42.3

### Patch Changes

- b8fd442: Stopping a dev-server process group polls its liveness every 100 ms instead of 300 ms, so stops return sooner.
- Updated dependencies [fc926fc]
  - @alignfirst/docmap@0.13.1

## 0.42.2

### Patch Changes

- e5e9e26: Pointed the error for the retired `ports.names` and `ports.mainWorktree` keys at `alignfirst setup guide upgrade`.

## 0.42.1

### Patch Changes

- Updated dependencies [d440e00]
  - @alignfirst/docmap@0.13.0

## 0.42.0

### Minor Changes

- 3611bd2: Added multi-stack workspace/dev commands, unified `alignfirst.json`/`.jsonc` configuration, companion recipes/runtime storage and explicit developer instructions. Before upgrading, follow `docs/upgrading-multi-stack-workspaces.md` to account for resources and convert retired wrappers, settings, script context and runtime state together.

## 0.41.0

### Minor Changes

- 8d9b706: Added Bun CLI execution with runtime-preserving follow-up commands. Use `bunx --bun` for published CLIs or `bun --bun run` for project scripts on Bun-only hosts.

### Patch Changes

- Updated dependencies [8d9b706]
  - @alignfirst/docmap@0.12.0

## 0.40.0

### Minor Changes

- 08bbe9e: Added adoption of externally created worktrees with duplicate-basename identities and `workspace teardown` to clean infrastructure without deleting worktree files or Git state.

## 0.39.0

### Minor Changes

- 081c019: Preserved hand edits to run files across restarts until ports or the new `runFilesInputs` change, with a warning when files are updated. Explicit `dev setup` still reconciles every file. Generated content now refreshes in entry order during rewrites. Failed write batches and main-directory renames trigger reconciliation at the next start.

## 0.38.0

### Minor Changes

- c2fc7c6: Breaking: `ports.names` became `ports.declare`, whose entries are names or `{ name, range?, mainWorktree? }`, and the `ports.mainWorktree` pins moved into these entries. A `range` dedicates a block of the port range to one name, so an outside allowlist, such as OAuth callback URLs, can list its ports. Follow "Declare Workspace Ports" in the alignfirst-upgrade reference.

### Patch Changes

- c2fc7c6: Fixed a double period in the dev setup failure message when the error already ended with one.
- c2fc7c6: Fixed `workspace remove` leaving the dev server running when `dev down` failed, for example on a config the package refuses. It now kills the recorded processes and warns that the callback `stop()` did not run.

## 0.37.0

### Minor Changes

- 9835d7e: Breaking: ports and the files that carry them move to the dev-server config (`ports`, `runFiles`), and infrastructure moves to its `setup` hook, run by the new `dev setup` (also before every start; `--force` re-provisions, so the hook must stay idempotent). `workspace setup --full` also runs the dev setup. Setup profiles are removed: build public URLs from `REMOTE_DEV_DOMAIN` or `REMOTE_DEV_HOST` in run-file patches. Linked workspaces get new ports; `ports.mainWorktree` keeps the main worktree's.

## 0.36.0

### Minor Changes

- 5ca2919: `workspace setup` now re-applies the `patch` of an existing gitignored file without `--force`, rewrites the file only when the result differs, and reports the rewritten files on stdout (`Updated <paths>`). It refuses a `patch` that is not idempotent; entries without `patch` keep skipping existing files.
- d30843d: Added `ports.layout: "serviceMajor"`: each name owns a range of `maxWorkspaces` consecutive ports and a workspace takes its index in every range, so appending a name moves no existing port. The default `workspaceMajor` layout is unchanged. `compute` now receives `step`, the distance between two consecutive offsets.

## 0.35.0

### Minor Changes

- 7af8fd1: Added `helpers.composeProjectName(name)`, the Docker Compose project name of a workspace. A finalize failure in a setup started from another worktree now suggests retrying from inside the target worktree.

## 0.34.0

### Minor Changes

- 30b9db6: Moved to the `@alignfirst` npm scope. `alignfirst` itself stays unscoped, and the previous names are deprecated and receive no further releases.
  
  Replace the `@paleo/` prefix in your dependencies, then in the two scaffolded files that hardcode the scope as a path: the `include` of `./node_modules/@alignfirst/openclaw-test/docker-compose.yml` in `docker-compose.yml`, and `plugins.load.paths` under `node_modules/@alignfirst/openclaw-{discord,slack}-mock` in `openclaw.json`. A bumped dependency alone leaves `openclaw-test env up` failing on a missing Compose include, with the mock channels unloaded.

### Patch Changes

- 30b9db6: Added the `homepage` field pointing to https://alignfirst.paroi.tech, and a link to the product page in the README of each presented product.

> Version 0.33.1 and every version below it was published as `@paleo/workspace`.

## 0.33.1

### Patch Changes

- d6b0b40: Prevented new workspace branches from inheriting an upstream from `--from`.

## 0.33.0

### Minor Changes

- 44e1f9e: The kernel checks `portRange` in `.alignfirst.json` against the port scheme.

## 0.32.0

### Minor Changes

- 01074ee: Added `--profile <name>` to `workspace setup`.

## 0.31.0

### Minor Changes

- 214ee98: Added fallback templates for main-worktree file sources and workspace context for generated content.

## 0.30.3

### Patch Changes

- 2877daa: `workspace setup` now creates nested shared-directory links correctly and excludes them only in the linked worktree.

## 0.30.2

### Patch Changes

- 801309f: Published from CI with an npm provenance attestation, verifiable with `npm audit signatures`.

## 0.30.1

### Patch Changes

- 349915e: Improve `migrate-registry-0.30`.

## 0.30.0

### Minor Changes

- fddf1e2: Breaking: new config shape and names in the wrapper scripts, and ports are now optional. Existing workspaces are preserved. To upgrade, follow the steps below.

Install or upgrade the `alignfirst-setup-guide` skill first — an older copy still teaches the previous config shape:

```sh
npx skills add https://github.com/paleo/alignfirst --skill alignfirst-setup-guide
```

Then give this prompt to your agent:

```md
Upgrade `@alignfirst/workspace` to its latest version, then use the _alignfirst-setup-guide_ skill to rewrite our workspace wrapper scripts (`workspace.mjs` / `dev-server.mjs`) to the new config shape. Keep the old `basePort` as `ports.base` and the old `portStep` as `ports.perWorkspace`, so every workspace keeps its ports.

Our infrastructure names may be derived from the slot number, which no longer exists. Where that is the case, derive them from the workspace name instead, and tear down the old-named containers and volumes before migrating — after the migration their names can no longer be reconstructed. Each surviving linked worktree also keeps those old names inside its gitignored config, which merging and reinstalling does not regenerate: run `workspace setup --force` in each one.

Then run `workspace migrate-registry-0.30` from the main worktree, and follow the instructions it prints.

Commit, then verify the whole lifecycle on a throwaway branch: `workspace setup -c <branch>`, check that the linked worktree's gitignored files carry its own ports, start its dev server, and finish with `workspace remove`.
```

You can delete the `alignfirst-setup-guide` skill as soon as it's done.

## 0.29.0

### Minor Changes

- 60afd89: `workspace setup` now creates a missing shared directory in the main worktree instead of skipping its symlink, so directories like `.local` exist before the first linked worktree needs them. A broken symlink at a shared directory's place in the main worktree is reported as an error.

## 0.28.0

### Minor Changes

- `workspace setup` gains `--dedupe` (append `-2`, `-3`… when the branch name is taken) and `-d`/`--detached` (return once the worktree exists and finalize in the background). A conflicting branch name now fails with a clear error instead of a raw git fatal, and blocking setup shows a progress ticker fed by a new `progress()` callback on `finalizeWorktree`.

## 0.27.0

### Minor Changes

- The workspace CLI now prints its version with `-v`/`--version`. To free `-v` for this, the `--verbose` flag loses its `-v` short alias — use `--verbose` in full.

## 0.26.0

### Minor Changes

- eb16d88: `workspace setup` now always **blocks** until the detached finalize reaches READY/FAILED (the removed `--wait` opt-in is the new default and only behavior).

## 0.25.5

### Patch Changes

- 1c6c16b: `wait --slot` and `status --slot` now accept the main worktree's reserved slot (its base port). Suggested commands in tips and errors are now prefixed for your package manager, and the `wait` tip after `setup` uses the worktree directory name — or no argument for the current worktree — instead of `--slot`.

## 0.25.4

### Patch Changes

- Improve the README.

## 0.25.3

### Patch Changes

- Streamline the README: define what a "workspace" is, and replace the verbose API dump with a pointer to the skill's reference.

## 0.25.2

### Patch Changes

- `--go` falls back to the `cd` hint (and reports the error) when `$SHELL` can't be started.

## 0.25.1

### Patch Changes

- Quote the `--go` `cd` fallback hint and dedupe the registry read in `resolveTarget`.

## 0.25.0

### Minor Changes

- Remove the unused workspace `owner` feature (`--owner`, `set-owner`, the OWNER column, and `owner` in the contexts/registry). Breaking: drop `owner` from `printSummary`.

## 0.24.0

### Minor Changes

- Select a workspace consistently across `remove`, `status`, `wait`, and `set-owner`: omit for the current worktree, give a directory (path or basename), or `--slot <port>`. Breaking: `remove <branch>` is gone — use the directory or `--slot`.

## 0.23.0

### Minor Changes

- `configFiles`: `source` is now required and discriminated by `kind` (`mainWorktree`, `newWorktree`, `content`); `patch` is now optional.

## 0.22.0

### Minor Changes

- Tear down an orphaned worktree's infrastructure on `prune`/`remove`. `finalizeWorktree` may return `{ extra }`, persisted on the slot and handed back to `purgeInfrastructure` (now also called for orphans, by name).

## 0.21.0

### Minor Changes

- 62afc9a: Add `--go` to `workspace setup`: open an interactive shell in the new worktree (exit to return). Falls back to printing a `cd` hint when `$SHELL` is unset or stdin is not a tty.

## 0.20.0

### Minor Changes

- 398e372: Self-heal orphaned workspaces (worktree deleted out-of-band). New `workspace prune` stops their dev-servers, drops the registry entries, and runs `git worktree prune`. `workspace list` auto-prunes the safe case; `workspace remove` now cleans up an already-deleted worktree too.
- 1273837: Self-documenting CLI: `workspace --guide` prints the full operating guide (every command, the directory layout, the guardrails), rendered in the project's package-manager syntax. Consumers point agents at the command instead of maintaining a separate `docs/workspace.md`.

## 0.19.1

### Patch Changes

- 4396c78: Point README Setup at the `alignfirst-setup-guide` skill.

## 0.19.0

### Minor Changes

- Rename the registry directory: `${runtimeDir}/shared-registry` → `${runtimeDir}/workspace-registry`. `workspace migrate-0.16 <old-registryDir>` now merges into the new location and accepts any old registry path — including a 0.17/0.18 `${runtimeDir}/shared-registry` — and relinks worktrees.

## 0.18.0

### Minor Changes

- 966b65d: `workspace remove` no longer checks the remote (`--no-remote-check` is gone — the local branch is always kept) and now refuses on uncommitted changes unless `--force`. `workspace setup <branch> [-c]` runs from any worktree; with `-c`, the new branch starts at the current worktree's HEAD, or at any commit-ish via the new `--from <ref>` option.

## 0.17.0

### Minor Changes

- b027838: Remove `registryDir`. The registry is now derived as `${runtimeDir}/shared-registry`, auto-symlinked per linked worktree by `workspace setup`. To migrate an existing registry: `workspace migrate-0.16 <old-registryDir>`.

## 0.16.0

### Minor Changes

- 8724de4: Add `source` option to `configFiles` entries to override a config file's initial content.

### Patch Changes

- 5494483: Report a failing callback server's `start()` cleanly instead of as an unhandled stack trace.

## 0.15.1

### Patch Changes

- Fix the foreground log-follow offset to count raw bytes (a log with invalid UTF-8 no longer skews where following resumes), and guard `lastLines` against a non-positive count.

## 0.15.0

### Minor Changes

- `dev` (foreground): stream logs from the first byte so the whole startup is visible live, and attach to an already-running dev-server (replay recent log + follow; CTRL+C detaches) instead of refusing to start.

## 0.14.2

### Patch Changes

- Dedupe the dev-server spawn-and-rollback path and make foreground startup interruptible without double-teardown: a CTRL+C arriving while servers were still starting could roll back twice and exit with a nondeterministic code. The signal handler now owns teardown, and the in-flight failure defers to it.

## 0.14.1

### Patch Changes

- Foreground `dev` now exits on its own when its servers are stopped externally (`dev down`, `down --all`, eviction, or a manual kill) instead of hanging on dead servers and holding the terminal.

## 0.14.0

### Minor Changes

- b05c1fc: Add `dev status` (report UP/DOWN) and `dev restart` (stop then background-start) subcommands. Rename `workspace info` to `workspace status` (breaking).

## 0.13.0

### Minor Changes

- 31c3668: `dev` subcommands + foreground mode; `workspace list` DEV column

## 0.12.0

### Minor Changes

- Align user-facing vocabulary on "workspace" and tidy generated names.

## 0.11.1

### Patch Changes

- Improved the CLI help.

## 0.11.0

### Minor Changes

- 18f400e: Renamed to @alignfirst/workspace, single-verb setup CLI.

## 0.10.3

### Patch Changes

- Upgraded package metadata

## 0.10.2

### Patch Changes

- First version in changelog
