# Pin the CLI Version

By default, nothing is pinned: the installed CLI follows each release. A pin lets the user choose when to update. No command writes a pin; the steps below are manual.

## How a pin works

The `cliVersion` field states the exact version that must run: `x.y.z`, with an optional prerelease suffix. A range, a tag or a URL is invalid. An invalid global pin is ignored with a warning: the commands then run without a global pin. A settings file that is not valid JSON blocks the commands; see `{{CMD}} setup guide settings`.

The installed CLI runs the pinned release from its store; see `{{CMD}} setup guide install`. Each call resolves the pin of its own directory, so projects pinned to different versions run side by side. A release missing from the store is fetched on first use, with one line on stderr. When it cannot be added, the command fails with the reason.

A runner call without the installed CLI fails on any version other than the pin, so a pinned project also needs that version as an exact dev-dependency.

Some commands run on another release when the pinned one is unavailable. `--version`, `--help`, `doctor`, `setup` and `config` diagnose and repair the pin. `workspace setup`, `workspace wait`, `dev setup` and `dev down` prepare a worktree and stop the services of another one. `code status` follows a running coding agent. `install`, `update` and `uninstall` always run on the launched release.

## Project pin

It pins `alignfirst` in one project. Set the top-level `"cliVersion": "<version>"` in the selected configuration file, and commit it; see `{{CMD}} setup guide configuration`.

The project pin takes precedence over the global pin.

## Global pin

It pins `alignfirst` on the machine, for the AlignFirst home whose settings hold it. Set the root key `cliVersion` in `{{ALIGNFIRST_HOME}}/settings.json`:

```json
{ "cliVersion": "<version>" }
```

A global pin suspends the background update of its AlignFirst home. Another home can still update the CLI: the pinned release stays in the store, and the shared skills stay as they are. `{{CMD}} setup guide settings` describes the other keys of the file.

## Prepare a release

`{{CMD}} install <version>` adds a release to the store before its first use, such as before working offline. It requires the installed CLI, and changes nothing else.

## Verify

Run `{{CMD}} --version` from the project and compare its output with `cliVersion`. `{{CMD}} doctor` shows the pins, the install and whether the running version matches.

## Upgrade and unpin

To upgrade, edit `cliVersion`. The next call fetches the new release. Without the installed CLI, update the dev-dependency in the same change.

To unpin, remove `cliVersion`. The default release then runs, and `update` prunes the former pinned release once it has been unused for 30 days.

## Limits

- Without the installed CLI, workspace setup and cross-worktree stops run the caller's version in the target worktree, even when the target pins another one.
- Without the installed CLI, `workspace remove`, run on the current worktree, continues in the main worktree under the caller's version. When the main worktree pins another version, run it from the main worktree.
- A release older than the `cliVersion` field rejects it in the project configuration.
- A release older than the installer warns "ignoring unknown alignfirst global setting" for `autoUpdate` and `preferInstalled`.
