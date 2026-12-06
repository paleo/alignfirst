# Pin the CLI Version

By default, nothing is pinned: the runner follows each release. A pin lets the user choose when to update. No command writes a pin; the steps below are manual.

## How a pin works

`{{CMD}}` names no version. Through `npx` or `bunx`, it runs the project's local dev-dependency when there is one, else the global install, else the latest release. The same holds for `aligndev`. A pin installs the chosen version where the runner finds it.

The `cliVersion` field states the exact version that must run: `x.y.z`, with an optional prerelease suffix. A range, a tag or a URL is invalid. Any other version fails before running a command.

`--version`, `--help`, `doctor`, `setup` and `config` run under any version, so a mismatch can be diagnosed and repaired. For `aligndev`, `--version` and `--help` do.

## Project pin

It pins `alignfirst` in one project:

1. Add `alignfirst` as an exact dev-dependency: `npm install --save-dev --save-exact alignfirst@<version>`, or `bun add --dev --exact alignfirst@<version>`. Another package manager uses its own exact dev-dependency command.
2. Set the top-level `"cliVersion": "<version>"` in the selected configuration file; see `{{CMD}} setup guide configuration`.
3. Commit the manifest, the lockfile and the configuration file together. The lockfile also pins the transitive dependencies.

The project pin takes precedence over the global pin.

## Global pin

It pins a CLI on the machine. Obtain the user's approval first, as for any global installation.

- `alignfirst`: run `npm install --global alignfirst@<version>` or `bun add --global alignfirst@<version>`, then write `~/.alignfirst/settings.json`:

  ```json
  { "cliVersion": "<version>" }
  ```

  This file recognizes only `cliVersion`. An unknown key is ignored with a warning.

- `aligndev`: run `npm install --global aligndev@<version>` or `bun add --global aligndev@<version>`, then set the root key `cliVersion` in `~/.alignfirst/aligndev.settings.json`; see `{{CMD}} setup guide aligndev-settings`.

## Verify

`{{CMD}} --version` prints the pinned version. `{{CMD}} doctor` shows the pins and whether the running version matches. For `aligndev`, `--version` prints its version.

## Upgrade and unpin

To upgrade, install the new version and edit `cliVersion` in the same change.

To unpin, remove `cliVersion`. The install can stay.

## Limits

- A project without a `package.json` relies on the global install, so one machine holds one version for all such projects.
- `pnpm dlx` and `yarn dlx` always download a release, so they fail the check in a pinned project. `npx` and `bunx` find the local install.
- Under fnm or nvm, a global install belongs to one Node.js version.
- A worktree without installed dependencies runs the global install or the latest release, so the check fails there until the dependencies are installed.
- A release older than the field rejects it in the project configuration.
- A pinned `alignfirst` under a newer `aligndev` can raise AlignDev's "upgrade AlignFirst" diagnostics.
