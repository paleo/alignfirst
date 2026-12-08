{{#DEV}}
# Workspace & Dev Server — Guide

{{/DEV}}
{{^DEV}}
# Workspace — Guide

{{/DEV}}
{{#DEV}}
A **workspace** is a git worktree (with its branch) plus its own dev setup: dedicated ports, config files, infrastructure such as a database, and a dev server you can bring up or down. Ports and infrastructure arrive with the first `{{DEV_BASE}}` or `{{DEV}} setup`. Workspaces are isolated, so you can run several branches in parallel.

{{/DEV}}
{{^DEV}}
A **workspace** is a git worktree (with its branch) plus its own dev setup: symlinked shared directories and seeded config files. Workspaces are isolated, so you can work on several branches in parallel.

{{/DEV}}
## Setting up a workspace

Use `npx -y alignfirst workspace` on Node or `bunx --bun alignfirst workspace` on Bun. No project wrapper, package manifest or local JavaScript dependencies are required. The selected `alignfirst.json` or `.jsonc` supplies optional `workspace`/`devServer` recipes. Project selection is branch-local; companion selection shares the complete document without merging sections.

Setup requires usable effective `.plans` and selected runtime storage before branch creation. Project runtime lives in `.data`, where the kernel owns `.data/logs/` and `.data/{{REGISTRY_SUBDIR}}/`; both must be ignored and untracked, through a single `.data` ignore rule. A clone that still holds `.local-wt/{{REGISTRY_SUBDIR}}` stays on `.local-wt` until upgraded with `alignfirst setup guide upgrade-data-dir`. Companion runtime creates no checkout directory or registry link. Prepare local/shared work files or select a companion separately. Setup never provisions plans, registers a companion or edits tracked ignore rules.

Without a manifest, setup shares effective plans and usable untracked `.local` when present, then completes synchronously. This means protocol-ready; dependencies and applications are not prepared. Additional `sharedDirs` do not replace these defaults. Tracked `.local` stays branch-local.

```sh
{{COMMANDS:setup}}
```

With `-c`, the new branch starts at the current worktree's HEAD (like `git switch -c`); `--from <ref>` accepts any commit-ish as the base. New branches have no upstream; set one when you first push. When the branch name is already taken, `setup -c` errors; add `--dedupe` to append `-2`, `-3`… instead.

With a branch argument, `setup` creates a worktree. Without one, it adopts the current Git worktree, including externally created worktrees under any parent directory. It preserves the path, branch and index, links shared directories, seeds declared config files, then runs any declared finalize steps. `--path <path>` selects an exact existing root without a branch, or a new disjoint destination with one. An explicit destination is never suffixed.

Declared finalize steps stream to the setup log. Setup blocks until preparation reaches `ready` or `failed`, showing a progress ticker (`--verbose` follows the full log instead). Pass `-d`/`--detached` to return as soon as the worktree exists and continue the setup in the background; join it later with `wait`.

Main work-files and runtime protection must be ready before creating linked worktrees. Main-worktree setup itself is optional.

{{#DEV}}
`setup --full` also runs the dev setup once the workspace is ready: ports, run files and infrastructure. A dev failure leaves the workspace ready and makes the command exit 1; `{{DEV}} setup` retries it.

{{/DEV}}
### External-tool hooks

Configure these generic hooks in the tool that creates and deletes your worktrees. Each runs **inside the target worktree**, using the project's runtime:

```sh
{{COMMANDS:hooks}}
```

The installed CLI loads the target worktree's manifest. Blocking setup is the hook default; detached setup must be joined with `wait` before cleanup.

### Recovery from a failed setup

If setup fails (check the setup log), do **not** delete the worktree. From inside it, `setup` is idempotent. Fix the issues and repeat until the log ends with `READY:`:

```sh
{{COMMANDS:recovery}}
```

Run the installed CLI from the target worktree even when project dependencies are missing. Internal finalization and dev-setup children retain that CLI installation and runtime, and load the target's recipe.

## Inspecting workspaces

```sh
{{COMMANDS:inspect}}
```

Names in `list` are opaque **registered names**, usually directory basenames and suffixed when another path already owns that name. Paths select exactly; there is no basename-search fallback. A registered name also selects an orphan whose directory is gone. Independent clones have independent registries.

Listing combines Git worktrees, resource registrations and external runtime owners. Runtime-only rows have no registered name or recipe. Unprepared trees have no registered name. Detached, locked, missing/prunable trees and registered orphans remain visible; listing never adopts or deletes them.

`setup`, `list`, `status`, `wait`, `teardown`, `remove` and `prune` accept `--json`. stdout contains one result document; progress and diagnostics use stderr. Failures exit nonzero without a success document. `--enter` and `--json` cannot be combined.

## Cleaning up without deletion

```sh
{{COMMANDS:teardown}}
```

`teardown` stops recorded services, purges configured infrastructure (including volumes where configured), and releases registration and ports. It preserves worktree files, installed dependencies, seeded/runtime files, shared links and Git state, even when dirty. Main-worktree teardown preserves the shared registry directory and other entries. It is not a filesystem reset.

Wait for pending setup before cleanup. Failed or partial setups are eligible; teardown has no force or all mode. After success, repeating it succeeds without purging again. A thrown purge error retains the registered name for retry. Hooks that swallow purge errors remain best-effort; a zero exit does not prove external-resource deletion.

Run `setup` afterward to adopt and finalize the retained worktree again. Former names, collision suffixes and ports are not reserved after removal from the registry.

{{#DEV}}
Subsequent `{{DEV}} setup` provisions it again.

{{/DEV}}
## Removing a workspace

```sh
{{COMMANDS:remove}}
```

{{#DEV}}
Stops the dev server (if running), tears down infrastructure, drops the registry entry, and removes the worktree. The local branch is always kept.

{{/DEV}}
{{^DEV}}
Tears down infrastructure, drops the registry entry, and removes the worktree. The local branch is always kept.

{{/DEV}}
Removal refuses on uncommitted changes. Pass `--force` to discard them. When removing the current worktree, the script prints the main worktree path; `cd` there afterward.

`remove`, `teardown` and `status` default to the current Git worktree, including from nested directories. Select another by exact path or registered name from `list`. Removal adds Git worktree deletion to cleanup, then deletes only the verified target runtime. Teardown retains runtime files/logs and leaves Git deletion to you or your external tool. External deletion can leave clean runtime-only state for explicit prune. Failed disposal retains retry identity.

**NEVER** delete a branch unless the user explicitly requests it.

### Healing orphaned workspaces

A workspace is **orphaned** when its worktree dir was deleted out-of-band (manual `rm -rf`, bare `git worktree remove`). `list` retains its registered cleanup identity. Explicit `prune` cleans resources and verified runtime, including runtime-only orphans left after teardown and external deletion. Live preparation/finalizer or startup ownership blocks cleanup even when the checkout is gone:

```sh
{{COMMANDS:prune}}
```

### A worktree without setup

When you only want a bare worktree (no symlinks, no config files, no finalize step), use the `git worktree` CLI directly.

{{#DEV}}
## Dev server

`{{DEV_BASE}}` starts the dev server in the **foreground**: it holds the terminal, tails logs, and stops cleanly on CTRL+C. For agents, `up` starts it in the **background** and returns once ready.

```sh
{{COMMANDS:dev}}
```

A workspace's ports are allocated at its first dev start, stay fixed, and are listed by `{{WS}} list` / `status`.

**Concurrent cap.** `dev` / `dev up` count live dev environments within this repository, not individual processes. `maxConcurrentDevServers` accepts a number or `{ env, default }`; omission/zero means unlimited. Unset overrides use the default; defined values must be nonnegative safe decimal integers. Invalid values fail before startup effects. Inspection and cleanup do not resolve overrides; no dotenv is loaded. At the cap, the start errors with a table of active servers and exits non-zero. Make room via `down` in another worktree, `down --all`, or `up --evict` (stops the oldest live one and starts).

**Maximum duration.** When the resolved duration from `devServer.maxDurationMinutes` (or the inherited `devServer.defaultMaxDurationMinutes` machine default) is finite, each real start records an `expiresAt` deadline and launches a detached watchdog whose output goes to `{{RUNTIME_DIR}}/logs/dev-server-watchdog.log`. At the deadline, the watchdog stops the run as `dev down` would, without purging infrastructure; `dev status` then reports DOWN and a failed automatic stop stays `cleanupPending` for `dev down`.

**Two-tier shutdown.** `down` (and a foreground CTRL+C) stops dev processes and configured callbacks, which may stop containers. Destructive infrastructure purge belongs to `workspace teardown`, `remove` and `prune`.

### Driving the dev server in another worktree

```sh
{{SNIPPET:drive-dev}}
```

{{/DEV}}
## Directory layout

- `{{RUNTIME_DIR}}/` — per-worktree runtime data (not shared). In a checkout, the kernel owns only the names below and the project owns the rest, including recipe files and shared directories:
{{#DEV}}
  - `logs/` — dev-server + setup logs.
{{/DEV}}
{{^DEV}}
  - `logs/` — setup logs.
{{/DEV}}
- `{{REGISTRY_SUBDIR}}/` is shared registry storage. Project mode uses main's `.data/{{REGISTRY_SUBDIR}}`, linked from each linked worktree's `.data`. Companion mode addresses `<companion>/.data/{{REGISTRY_SUBDIR}}` directly, with separate path-derived runtimes below `<companion>/.data/worktrees/`; the kernel owns that whole tree. `alignfirst config --json` reports absolute `registryDir` and `runtimeDir`.
- Scripts read `ALIGNFIRST_WORKSPACE_CONTEXT.runtimeDir` for owned sidecars. Optional `configurationDir` locates configuration-owned helpers; it does not change command cwd.
- Before changing placement/source, clean under the old selection. There is no placement-history registry or automatic recovery of manually hidden storage.
{{LAYOUT:shared}}
