# Pin the CLI Version

By default, nothing is pinned: the runner follows each release. A pin lets the user choose when to update. No command writes a pin; the steps below are manual.

## How a pin works

`{{CMD}}` names no version. Through `npx` or `bunx`, it runs the project's local dev-dependency when there is one, else the global install, else the latest release. The same holds for `aligndev`. A pin installs the chosen version where the runner finds it.

The `cliVersion` field states the exact version that must run: `x.y.z`, with an optional prerelease suffix. A range, a tag or a URL is invalid. Any other version fails before running a command.

`--version`, `--help`, `doctor`, `setup` and `config` run under any version, so a mismatch can be diagnosed and repaired. So do `workspace setup`, `workspace wait`, `dev setup` and `dev down`: a fresh worktree can be prepared before its dependencies are installed, and the services of another worktree can be stopped. For `aligndev`, `--version`, `--help` and `code status` run under any version.

## Project pin

It pins `alignfirst` in one project:

1. Add `alignfirst` as an exact dev-dependency: `npm install --save-dev --save-exact alignfirst@<version>`, or `bun add --dev --exact alignfirst@<version>`. Another package manager uses its own exact dev-dependency command.
2. Set the top-level `"cliVersion": "<version>"` in the selected configuration file; see `{{CMD}} setup guide configuration`.
3. Commit the manifest, the lockfile and the configuration file together. The lockfile also pins the transitive dependencies.

The project pin takes precedence over the global pin.

## Global pin

It pins a CLI on the machine. Obtain the user's approval first, as for any global installation.

Install with the package manager of the runner: `npm` for `npx`, `bun` for `bunx`. A runner may miss a global install made by another tool.

- `alignfirst`: run `npm install --global alignfirst@<version>` or `bun add --global alignfirst@<version>`, then write `~/.alignfirst/settings.json`:

  ```json
  { "cliVersion": "<version>" }
  ```

  This file recognizes only `cliVersion`. An unknown key is ignored with a warning.

- `aligndev`: run `npm install --global aligndev@<version>` or `bun add --global aligndev@<version>`, then set the root key `cliVersion` in `~/.alignfirst/aligndev.settings.json`; see `{{CMD}} setup guide aligndev-settings`.

## Verify

Run `{{CMD}} --version` and compare its output with `cliVersion`. Another version means the runner does not find the install. `{{CMD}} doctor` shows the pins and whether the running version matches. For `aligndev`, compare the output of its `--version`.

## Upgrade and unpin

To upgrade, install the new version and edit `cliVersion` in the same change.

To unpin, remove `cliVersion`. The install can stay.

## Limits

- A project without a `package.json` relies on the global install, so one machine holds one version for all such projects.
- `pnpm dlx` and `yarn dlx` always download a release, so they fail the check in a pinned project. `npx` and `bunx` find the local install.
- Under fnm or nvm, a global install belongs to one Node.js version.
- A worktree without installed dependencies runs the global install or the latest release. `workspace setup` works there; a command that enforces the pin can fail until the dependencies are installed.
- Workspace setup and cross-worktree stops run the caller's version in the target worktree, even when the target pins another one.
- `workspace remove`, run on the current worktree, continues in the main worktree under the caller's version. When the main worktree pins another version, run it from the main worktree.
- A release older than the field rejects it in the project configuration.
- A pinned `alignfirst` under a newer `aligndev` can raise AlignDev's "upgrade AlignFirst" diagnostics.
