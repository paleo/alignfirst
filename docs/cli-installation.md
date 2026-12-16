---
title: CLI Installation
summary: How the CLI installs its npm releases in a private store, runs them through a launcher, resolves the release of each call, hands over between releases, and updates itself and its skills.
read_when:
  - changing `alignfirst install`, `update` or `uninstall`, or their skills step
  - changing the store, the launcher, the `PATH` entry or the shell profile edit
  - changing the release resolution or the handover between releases
  - changing `main`, `MainOptions` or the launch evidence
  - changing the background update or the pruning
---

# CLI Installation

The CLI installs npm releases of itself in `~/.alignfirst/install/` and runs them through a launcher. `alignfirst setup guide install` covers the usage. The code lives in `packages/alignfirst/src/install/`, with the three commands in `src/commands/`. Each command also manages the skills; [agent-skills.md](agent-skills.md) describes that engine.

## Store

| Path | Content |
| --- | --- |
| `releases/<version>/` | One package-manager tree per release, with its `last-used` marker. The CLI is `node_modules/alignfirst/bin/alignfirst.mjs`; the handover imports `node_modules/alignfirst/dist/cli.js`. |
| `current-version` | The default release. |
| `staging/` | Trees being installed or removed. |
| `bin/alignfirst` | The launcher. |
| `install.json` | The install record: the runtime and the `PATH` entry. |
| `last-update-check` | Its modification time is the last background check. |
| `update.log` | The output of the last background update. |
| `update-claim` | Held by the call that starts the background update. |

`store.ts` computes the paths from a home and never reads the environment. An install exists when `install.json` and `current-version` are both readable and valid (`readInstall`). It reads no release tree. `install` writes the record last, so a failed first install leaves none. A release is present when its tree holds both entry points (`hasRelease`).

A mutation takes the store lock `~/.alignfirst/install.lock` (`withStoreLock`, on `acquirePidLock` of `src/pid-lock.ts`, shared with the work-files sync). The lock lies outside the store, so it still excludes the other sessions while `uninstall` removes the store. A busy lock is polled for five minutes, long enough for a package installation. The lock directory holds the owner's decimal `pid`, which older releases read, and a `token` unique to the acquisition. It is staged beside its path, then renamed into place complete. A dead owner's lock is taken over under a guard: a lock inside the stale one, named after its token. A reclaimer that dies holding the guard leaves a dead guard, taken over the same way. Releases up to 0.26 take over the work-files sync lock without a guard: one that saw a dead owner can still move aside the lock this release has just taken over, until every caller is upgraded. Files are replaced through a temporary file and a rename.

### Adding a release

`addReleaseUnderLock` adds an absent release under the caller's lock, so `install` and `update` add and activate a release in one hold. `addRelease` serves the other callers: it checks for the release, takes the lock, then requires the install, so a concurrent `uninstall` stays final. The addition removes an incomplete tree of the release, and empties `staging/`: under the lock, what remains there was interrupted. It writes a `package.json` that depends on the exact version, installs the tree without dev-dependencies and lifecycle scripts, checks the signatures under npm, runs the staged CLI with `--version`, checks for `dist/cli.js`, then renames the tree into `releases/`. A failure removes the staged tree.

`npm audit signatures` fails on an invalid signature, and when the signatures cannot be checked. Both block the addition. `install` and `update` accept `--skip-signature-check`, which applies to that call only; the background update and a release added on first use always check. When the signatures cannot be checked, the error says that the option exists and what it is for, without suggesting its use. When npm reports an invalid signature or attestation, the error says so and omits the option (`INVALID_SIGNATURE_PATTERN` in `package-manager.ts`): skipping the check would install a package that may be tampered with. `--no-json` keeps the text that the pattern reads, whatever the user's npm configuration.

The package manager follows the runtime: Bun under Bun, otherwise the `npm` beside `process.execPath`, then beside its real path, then on `PATH`. The runtime runs npm's script itself, so npm's `#!/usr/bin/env node` cannot select a project's Node.js. An `npm` wrapper script runs with the runtime's directory first on `PATH`. Every child runs with `externalProcessBaseline` (`src/launcher-env.ts`), so the variables that `npx` exports do not reach the nested package manager.

## Launcher

The launcher is a POSIX `sh` script with the store and the runtime as absolute, single-quoted paths. It reads `current-version` and `exec`s the recorded runtime with the release's `bin/alignfirst.mjs`. When the recorded runtime is gone, it falls back to `node` or `bun` on `PATH`, according to the recorded kind. A missing default or release fails with the repair command.

The recorded runtime is the real path of the runtime that ran `install` or `update`, so a project's `.nvmrc` and a version-manager shim leave the CLI unaffected. `install` prints it on a `Runtime:` line. `bunx` without `--bun` follows the bin's Node.js shebang when a Node.js is found, so it records Node.js; the output then gives `bunx --bun alignfirst install`, which records Bun.

`install` runs in one hold of the lock. It first enables `autoUpdate` and `preferInstalled` in the settings, so an invalid settings file fails before any change to the store. Without an install, both settings have no effect. It then adds the running release and makes it the default, unless the store holds a newer complete release. It links the launcher from the first match of `selectPathEntry`: `~/.local/bin` or `~/bin`, in `PATH` order; a directory of `PATH` that holds `brew`; `~/.local/bin`. Each must be writable and hold no foreign `alignfirst`: an entry that links neither to the launcher nor into a `node_modules/alignfirst/`. `install` thus replaces the link of a global npm installation. A repeated `install` reuses the recorded entry while it stays valid. Last in the lock, once the install record is written, `install --with-skills` installs the default skills and updates the installed ones, with the text of the running release (`refreshSkills`). It skips them when the running release is not the release of a global call, such as under a newer default release. Without the flag, `install` changes no skill. In the `managed` state, it reports when installed skills were left as they are and suggests `alignfirst skills install` if no command skill is installed. With or without `--with-skills`, a conflict produces the [migration diagnostic](agent-skills.md#handover-from-npx-skills). `install <version>` has no skills step.

When the first `alignfirst` on `PATH` does not run the launcher, `install` puts the entry's directory first on `PATH` through the shell profile. `pathSetupOf` (`shell-profile.ts`) picks the profile from `$SHELL`, and writes the line, with a directory under the home as `$HOME/…`. For bash on macOS, where Terminal opens login shells, the profile is the first existing file among `~/.bash_profile`, `~/.bash_login` and `~/.profile`, else a new `~/.bash_profile`: a login shell reads only that one. For bash elsewhere, it is `~/.bashrc`, read by the non-login shells of terminals. A login shell reads it only when its login file loads it, as the default login files of the distributions do. For fish, it is `fish/config.fish` under an absolute `$XDG_CONFIG_HOME`, else under `~/.config`, with `fish_add_path --path --move` so the directory moves first when it is already on `PATH`. A profile that already holds the line is left unchanged. Otherwise, at a terminal, `install` asks: Enter, `y` and `yes` mean yes; `n`, `no` and an end of input mean no; another answer asks again. It asks with the store lock released, then appends the line under the lock when the profile still lacks it, so concurrent installs append it once. Without a terminal, it only prints the line. The terminal is `MainOptions.stdin` when its `isTTY` is `true`; it defaults to `process.stdin`, and the tests pass a stream that is no terminal.

A successful unversioned install without `--no-link` ends on stdout with a prompt to restart the coding agent, open the project and ask it to run `alignfirst setup guide`. The prompt follows any `PATH` or skill next steps and replaces the skills report's restart reminder. `--no-link` retains the report's usual reminder.

`uninstall` removes `preferInstalled`, the managed skills, the entry and the store, under the lock, so its settings change never interleaves with an `install`. Without an install, it removes no skill: AlignFirst manages none. It may run from a release that it deletes, so the skills step comes before the removal of the store: once the store is gone, it loads no module. It removes the entry only when it links to the launcher. It leaves the shell profile unchanged: the line may serve other tools.

The skills step of `install`, `update` and `uninstall` never fails its flow (`runSkillsStep`, `runSkillsUpdate`). An invalid `manageSkills`, an unreadable `npx skills` lock or a skill directory that refuses the write skips the step or warns, and the command exits 0.

## Release resolution

`main` resolves the release of every call except `install`, `update` and `uninstall`, before `--version` and `--help`. The rules are in `resolveRelease`, a pure function:

- **Installed**: the real path of the running package lies under `releases/`.
- **Redirected**: the call is no respawn, `invocation.launcher` is `packageRunner`, `preferInstalled` is `true`, an install exists, and the running release is installed or no prerelease. The gate reads only the install metadata: a default release whose tree is missing goes through the addition below. A package script that the invocation module cannot verify counts as a runner launch. A runner launch of a prerelease outside the store requests it explicitly, such as a preview under test. A runner such as `bunx` can run the launcher that it finds on `PATH`: the call then reaches an installed release, and is redirected too.
- **Target**: for a respawn, the running version. Otherwise the project pin, else the machine pin, else the default for a redirected call, else the running version.
- **Handover**: in store mode, when the target differs from the running version or the call is redirected. `setup guide` and `setup status` stay on the running release when the target predates `0.28.0`.

The resolution reads the settings through `peekReleaseSettings` and the project pin through `peekProjectPin`, both quiet: an invalid value counts as absent, and the release that runs the command reports it. Outside store mode, the call continues as before, and `assertPinnedVersion` fails on a mismatch.

A target absent from the store is added on first use, with one line on stderr. When that fails, a pin-exempt call (no command, `--version`, `--help`, or a pin-exempt command) continues on the running release; any other call fails with the reason and `alignfirst install <version>`.

## Contract between releases

The handover imports the target's `dist/cli.js` and returns the result of its `main`. `main(options?: MainOptions): Promise<number>` is thus a contract: a later release must keep accepting the fields of `MainOptions` (`src/context.ts`) and returning the exit code. A target that predates the installer runs as if launched directly.

The handover passes `argv`, `cwd`, `home`, the streams and `codeOverrides` as the running `main` resolved them. In the launch evidence, `entryPoint` becomes the target's `bin/alignfirst.mjs`, so a child that the CLI respawns, such as a workspace kernel, starts in the target. For a redirected call, `env` and `evidence.env` lose the package-runner variables, so the target resolves a direct launch and prints the bare form.

The workspace kernel respawns the CLI for its internal steps, such as `workspace __finalize` or a cross-worktree `dev down`, through `installedCliCommand`. The child's arguments start with the hidden `__respawn` (`RESPAWN_ARGUMENT` of `@alignfirst/workspace`), which `main` honors only before `workspace` or `dev`, and strips before it reads the command. The child runs in the parent's release, whatever the pins of its worktree. It skips the pin check and the redirection, so it never hands over.

`doctor` reads the entry point from the launch evidence: after a handover, `process.argv[1]` belongs to the launching release.

`update` runs `alignfirst skills update` of the new release as a child (`runSkillsUpdate` in `src/skills/update-child.ts`): the recorded runtime with `releaseBin`, from the store root so that no project pin applies, in the environment of `externalProcessBaseline`. The command name and its exit codes are thus a contract too: 0 when the skills are current or another tool manages them, another code on a failure. The parent relays the child's report after its own lines.

## Updater

`update` asks the package manager for `alignfirst@latest` with `--json`, from the store directory: a project's npm configuration cannot change the tag or the output format. Under one hold of the lock, it checks the install again, adds that release, makes it the default, records the runtime again, rewrites the launcher, and prunes. Pruning keeps the default, the previous default (the one `update` just replaced), the machine pin and the releases whose `last-used` marker is younger than 30 days. A run from the store refreshes its marker once a day; a failed refresh is ignored, so a read-only home works. A pruned release is renamed into `staging/` before its deletion.

With the lock released, `update` invokes `skills update` through the incoming release even when already current (see "Contract between releases"). The child writes the skills only while its release stays the release of a global call: a later `update` may have made a newer release the default meanwhile. A failed child is a warning, with the child's stderr indented below, so no line starts with `Error:`.

When a machine pin selects a release other than the incoming one, `update` skips the child, leaves the skills unchanged and names the pin on stdout.

A store-mode call starts a background `update` when `shouldStartUpdate` holds: `autoUpdate` is `true`, no machine pin is set, `last-update-check` is older than 24 hours, and the command is neither a store command nor `skills`. A background update must not rewrite the skills beside a `skills` command of an older release. The call takes `update-claim` without waiting and checks the schedule again, so concurrent calls start one update. It touches `last-update-check` first; when that fails, it starts nothing. It spawns the launcher with `update`, detached, so the update runs with the recorded runtime, never a project's Node.js. Its output overwrites `update.log`.

The message of a failed `update` starts with `Error:`, and a successful one prints no line that starts so. `doctor` and the `setup status` report show the first such line of `update.log`, beside the install, the two settings, a missing recorded runtime, an `alignfirst` missing from `PATH`, and an `alignfirst` on `PATH` that is not the launcher.

When the first `alignfirst` on `PATH` does not run the launcher, `doctor` checks the recorded entry, else the launcher itself. An entry that no longer leads to an executable launcher gets the package-runner form of `install`, which repairs the link and the launcher. When `install` would find no free entry (`freePathEntry`), `doctor` names the foreign `~/.local/bin/alignfirst` to remove first. Otherwise, `doctor` names the competing `alignfirst`, or gives the line for the shell profile when none is found.
