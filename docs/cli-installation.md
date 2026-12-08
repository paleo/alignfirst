---
title: CLI Installation
summary: How the CLI installs its npm releases in a private store, runs them through a launcher, resolves the release of each call, hands over between releases, and updates itself.
read_when:
  - changing `alignfirst install`, `update` or `uninstall`
  - changing the store, the launcher or the `PATH` entry
  - changing the release resolution or the handover between releases
  - changing `main`, `MainOptions` or the launch evidence
  - changing the background update or the pruning
---

# CLI Installation

The CLI installs npm releases of itself in `~/.alignfirst/install/` and runs them through a launcher. `alignfirst setup guide install` covers the usage. The code lives in `packages/alignfirst/src/install/`, with the three commands in `src/commands/`.

## Store

| Path | Content |
| --- | --- |
| `releases/<version>/` | One package-manager tree per release, with its `last-used` marker. The CLI is `node_modules/alignfirst/bin/alignfirst.mjs`. |
| `current-version` | The default release. |
| `staging/` | Trees being installed or removed. |
| `bin/alignfirst` | The launcher. |
| `install.json` | The install record: the runtime and the `PATH` entry. |
| `last-update-check` | Its modification time is the last background check. |
| `update.log` | The output of the last background update. |
| `lock` | The store lock, a directory that holds the owner's pid. |

`store.ts` computes the paths from a home and never reads the environment. An install exists when the record and the default release are both readable (`readInstall`).

A mutation takes the store lock (`withStoreLock`, on `acquirePidLock` of `src/pid-lock.ts`, shared with the work-files sync). A busy lock is polled for five minutes, long enough for a package installation. A dead owner's lock is taken over. Files are replaced through a temporary file and a rename.

### Adding a release

`addRelease` checks for the release, takes the lock, checks again, and empties `staging/`: under the lock, what remains there was interrupted. It writes a `package.json` that depends on the exact version, installs the tree without dev-dependencies and lifecycle scripts, audits the signatures under npm, runs the staged CLI with `--version`, then renames the tree into `releases/`. A failure removes the staged tree.

The package manager follows the runtime: Bun under Bun, otherwise the `npm` beside `process.execPath`, then beside its real path, then on `PATH`. Every child runs with `externalProcessBaseline` (`src/launcher-env.ts`), so the variables that `npx` exports do not reach the nested package manager.

## Launcher

The launcher is a POSIX `sh` script with the store and the runtime as absolute, single-quoted paths. It reads `current-version` and `exec`s the recorded runtime with the release's `bin/alignfirst.mjs`. When the recorded runtime is gone, it falls back to `node` or `bun` on `PATH`, according to the recorded kind. A missing default or release fails with the repair command.

The recorded runtime is the real path of the runtime that ran `install` or `update`, so a project's `.nvmrc` and a version-manager shim leave the CLI unaffected.

`install` links the launcher from the first match of `selectPathEntry`: `~/.local/bin` or `~/bin`, in `PATH` order; a directory of `PATH` that holds `brew`; `~/.local/bin`. Each must be writable and hold no foreign `alignfirst`, which is an entry whose target is not the launcher. A repeated `install` reuses the recorded entry while it stays valid. `uninstall` removes an entry only when it links to the launcher.

## Release resolution

`main` resolves the release of every call except `install`, `update` and `uninstall`, before `--version` and `--help`. The rules are in `resolveRelease`, a pure function:

- **Installed**: the real path of the running package lies under `releases/`.
- **Redirected**: `invocation.launcher` is `packageRunner`, `preferInstalled` is `true`, and the store has a default release. A package script that the invocation module cannot verify counts as a runner launch.
- **Target**: the project pin, else the machine pin, else the default for a redirected call, else the running version.
- **Handover**: in store mode, when the target differs from the running version or the call is redirected.

The resolution reads the settings through `peekReleaseSettings` and the project pin through `peekProjectPin`, both quiet: an invalid value counts as absent, and the release that runs the command reports it. Outside store mode, the call continues as before, and `assertPinnedVersion` fails on a mismatch.

A target absent from the store is added on first use, with one line on stderr. When that fails, a pin-exempt call (no command, `--version`, `--help`, or a pin-exempt command) continues on the running release; any other call fails with the reason and `alignfirst install <version>`.

## Contract between releases

The handover imports the target's `dist/cli.js` and returns the result of its `main`. `main(options?: MainOptions): Promise<number>` is thus a contract: a later release must keep accepting the fields of `MainOptions` (`src/context.ts`) and returning the exit code. A target that predates the installer runs as if launched directly.

The handover passes `argv`, `cwd`, `home`, the streams and `codeOverrides` as the running `main` resolved them. In the launch evidence, `entryPoint` becomes the target's `bin/alignfirst.mjs`, so a child that the CLI respawns, such as a workspace kernel, starts in the target. For a redirected call, `env` and `evidence.env` lose the package-runner variables, so the target resolves a direct launch and prints the bare form.

`doctor` reads the entry point from the launch evidence: after a handover, `process.argv[1]` belongs to the launching release.

## Updater

`update` asks the package manager for the `latest` version, adds that release, makes it the default, records the runtime again, rewrites the launcher, and prunes. Pruning keeps the default, the previous default (the one `update` just replaced), the machine pin and the releases whose `last-used` marker is younger than 30 days. A run from the store refreshes its marker once a day; a failed refresh is ignored, so a read-only home works. A pruned release is renamed into `staging/` before its deletion.

A store-mode call starts a background `update` when `shouldStartUpdate` holds: `autoUpdate` is `true`, no machine pin is set, and `last-update-check` is older than 24 hours. The call touches `last-update-check` first; when that fails, it starts nothing. It spawns the launcher with `update`, detached, so the update runs with the recorded runtime, never a project's Node.js. Its output overwrites `update.log`.

A failed `update` ends its output with a line that starts with `Error:`. `doctor` and the setup report read the last line of `update.log` against that rule, beside the install, the two settings, a missing recorded runtime and an `alignfirst` on `PATH` that is not the launcher.
