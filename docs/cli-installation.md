---
title: CLI Installation
summary: How the CLI installs its releases in a store, runs them through a launcher, and selects the release of each call.
read_when:
  - changing `install`, `update`, `uninstall` or the store
  - changing the release resolution or a contract between releases
  - changing the background update
---

# CLI Installation

The CLI installs npm releases of itself in a store, `~/.alignfirst/install/`, and runs the default one through a launcher on `PATH`. The OS account has one store, whatever the [AlignFirst home](alignfirst-home.md). Each call then resolves the release that runs it, and may hand over to another release of the store.

`alignfirst setup guide install` holds the usage: the `PATH` entry, the shell profile, the runtime, the signature check, the pruning rules and the diagnosis. The code lives in `packages/alignfirst/src/install/`, and the commands in `src/commands/install.ts`, `update.ts` and `uninstall.ts`. Each command also manages the skills: [agent-skills.md](agent-skills.md) describes that engine.

## Store

| Term | Meaning |
| --- | --- |
| Release | The package tree of one exact version, under `releases/<version>/`. It is present when it holds both entry points, `bin/alignfirst.mjs` and `dist/cli.js` (`hasRelease`). |
| Default release | The release named in `current-version`. The launcher runs it. |
| Launcher | `bin/alignfirst`, a POSIX `sh` script that runs the default release with the recorded runtime. |
| Entry | The link on `PATH` to the launcher. |
| AlignFirst homes | `alignfirst-homes.json`: the homes other than the default one that use the store. |
| Install record | `install.json`: the recorded runtime and the entry. |
| Install | A valid install record and a default release (`readInstall`). |

`Store` in `store.ts` lists every path of the store.

These rules span the commands:

- The install record completes an install. `install` writes it last, so a failed first install leaves none. The other commands test the install through `readInstall`, which reads no release tree.
- Every change to the store runs under the store lock, `~/.alignfirst/install.lock` (`withStoreLock`). The lock lies outside the store, so it still excludes the other sessions while `uninstall` removes the store. `install` and `update` add and activate a release in one hold, so no concurrent `uninstall` or pruning removes it first.
- A file is replaced through a temporary file and a rename. A release tree enters and leaves `releases/` through `staging/` and a rename. A reader thus sees a complete file or tree, or none.
- Every child process of the installer runs with `externalProcessBaseline` (`src/launcher-env.ts`): the package manager, the staged CLI, the skills child and the background update. The variables that a package runner exports thus never reach it.
- The skills step of `install`, `update` and `uninstall` never fails the command: a problem skips the step or warns (`runSkillsStep`, `runSkillsUpdate`).
- `uninstall` leaves the shell profile unchanged: the line may serve other tools.

## Release resolution

`main` resolves the release of every call except `install`, `update` and `uninstall`, before `--version` and `--help` (`runResolvedRelease` in `release-resolution.ts`). The rules are in `resolveRelease`, a pure function.

| Term | Holds when |
| --- | --- |
| Installed | The real path of the running package lies under `releases/`. |
| Redirected | The call is a package-runner launch and no respawn, `preferInstalled` is `true`, an install exists, and the running release is installed or no prerelease. |
| Store mode | The call is installed or redirected. |

```mermaid
flowchart TD
  call["Call"] --> mode{"Store mode?"}
  mode -- no --> launched["Runs in the launched release, which checks the pins"]
  mode -- yes --> target["Target: the running version for a respawn; else the project pin (except for skills), the machine pin, the default release when redirected, the running version"]
  target --> differs{"Target differs from the running version, or redirected?"}
  differs -- no --> launched
  differs -- yes --> presplit{"setup guide or setup status, with a target before 0.28.0-0?"}
  presplit -- yes --> launched
  presplit -- no --> honors{"AlignFirst home from the variable, with a target before 0.38.0-0?"}
  honors -- "yes, pin-exempt call" --> launched
  honors -- "yes, other call" --> refusal["Fails, naming the target and the variable"]
  honors -- no --> present{"Target in the store?"}
  present -- yes --> handover["Hands over to the target"]
  present -- no --> add["Adds the target"]
  add -- added --> handover
  add -- "fails, pin-exempt call" --> launched
  add -- "fails, other call" --> failure["Fails, naming the install command"]
```

The [CLI version pin](companion-directories.md#cli-version-pin) defines the pins. The resolution reads them and the settings of the AlignFirst home in use before the release that runs the command is known. Its readers are quiet (`peekReleaseSettings`, `peekProjectPin`). An invalid value counts as absent, and the release that runs the command reports it.

## Contract between releases

A release calls another release in two ways. Each call is a contract that a later release keeps:

| Contract | Caller | Home |
| --- | --- | --- |
| `main(options?: MainOptions): Promise<number>`, from `dist/cli.js` | The handover | `MainOptions` in `src/context.ts` |
| The `skills update` command, its name and its exit codes | `update`, in the incoming release | `src/skills/update-child.ts` |

The handover passes what the running `main` resolved, with two changes. The launch evidence names the target's `bin/alignfirst.mjs` as its entry point, so a child that the CLI respawns starts in the target. A redirected call loses the package-runner variables, so the target resolves a direct launch and prints the bare form.

The workspace kernel and the dispatcher supervisor respawn the CLI for their child processes through `installedCliCommand`, with the hidden argument `__respawn` (`RESPAWN_ARGUMENT` of `@alignfirst/workspace`). `main` honors it only before the commands of `RESPAWN_COMMANDS` (`src/cli.ts`). The child runs in the parent's release, whatever the pins of its worktree. It skips the pin check and the redirection, so it never hands over.

The pid lock of `src/pid-lock.ts` serves the store lock and the work-files sync lock. Its directory holds the owner's decimal `pid`, which older releases read, and the start time that tells the owner from a later process with the same pid. Releases up to 0.26 reclaim the sync lock without a guard. Until every caller is upgraded, such a release can still move aside a lock that this release has just taken over from a dead owner.

## Updater

`update` adds the `latest` release, makes it the default, records the runtime again and prunes, in one hold of the lock. The pruning keeps the pins of [every AlignFirst home](alignfirst-home.md#two-scopes). With the lock released, it runs `skills update` of the incoming release as a child, from the store root so that no project pin applies. A machine pin on another release skips the child: that release keeps running, and its skills stay.

A store-mode call starts a background `update` at most once a day (`shouldStartUpdate`). `update-claim` lets one of the concurrent calls start it. It spawns the launcher, detached, so the update runs with the recorded runtime, never a project's Node.js. Its output overwrites `update.log`.

A failed `update` prints a line that starts with `Error:`, and a successful one prints none. `doctor` and `setup status` report the first such line of `update.log`. A failed skills child is therefore a warning.
