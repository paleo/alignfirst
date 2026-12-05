# Upgrade the Runtime Directory to `.data`

The workspace runtime directory moved from `.local-wt` to `.data`. In a checkout, the kernel owns `.data/logs/` and `.data/workspace-registry/`; the rest of `.data` belongs to the project. `{{CMD}} setup guide workspace` describes the layout.

A clone stays on `.local-wt` while its main worktree, or its companion directory, holds `.local-wt/workspace-registry` and no `.data/workspace-registry`. The `workspace` and `dev` commands then print a warning, and the `Legacy` item of the `{{CMD}} setup` report names this topic. A leftover `.local-wt` in a clone already on `.data` is reported the same way: move what it still holds, as in steps 3 and 4, then remove it.

The migration is manual. It covers one clone with all its worktrees. A teammate who pulls the ignore-rule commit before upgrading their own clone meets the "not ignored" failure of `{{CMD}} workspace setup`, which names this topic. A fresh clone of a project that still ignores only `.local-wt/` meets the same failure; only step 2 applies to it.

Commands are Unix-style. Adapt them for another shell.

## Runbook

1. Run from the main worktree. Stop every dev server of the clone with `{{CMD}} dev down --all`. Record the worktrees with `{{CMD}} workspace list`.
2. In `.gitignore`, replace the `.local-wt/` rule with two rules, `.data/logs/` and `.data/workspace-registry` (without a trailing slash), then commit `.gitignore` alone. A clone whose `.gitignore` already carries these rules skips this step. Rules kept in `.git/info/exclude` are replaced there, without a commit.
3. In the main worktree, move `logs/`, `workspace-registry/` and every other file from `.local-wt` to `.data`. When `.data` already holds a `logs` or `workspace-registry` entry, stop and resolve the conflict with the user.
4. In each linked worktree, move the files the same way. Replace the moved `workspace-registry` link with one toward the main worktree's registry: `ln -s <main>/.data/workspace-registry .data/workspace-registry`. A linked worktree whose branch lacks the step 2 commit still ignores `.local-wt/` only, so the moved runtime shows as untracked there: bring the commit into that branch (merge, rebase or cherry-pick) before committing in it or running `{{CMD}} workspace setup`.
5. In `<main>/.data/workspace-registry/workspaces.json`, replace `/.local-wt/` with `/.data/` in the stored absolute paths: `storage.registryDir`, and each `runtimeOwners[*].runtimeDir`. Leave the worktree paths unchanged.
6. In companion placement, apply steps 3 and 5 to `<companion>/.local-wt` instead: move its content to `<companion>/.data`, then edit `<companion>/.data/workspace-registry/workspaces.json`. The checkouts hold no runtime directory.
7. Remove the empty `.local-wt` directories. Verify with `{{CMD}} workspace list`: it lists every worktree, without the legacy warning.
