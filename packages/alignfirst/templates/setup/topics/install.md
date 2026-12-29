# Install the CLI

The installed CLI runs as the bare `alignfirst`, without a package runner. The skills call it in that form, so they require it.

Supported systems: Linux and macOS, and Windows through WSL. On native Windows, `install` fails: run AlignFirst in WSL, or install the `npx` variant of the skills (`{{CMD}} setup guide skills`).

## Install

With the user's approval, as for any global installation, run:

```sh
{{RUNNER_CMD}} install
```

It adds the running release to the store, `~/.alignfirst/install/`, and makes it the default unless the store holds a newer one. It writes the launcher, links it on `PATH`, and enables the two settings below. With `--with-command-skills`, it then installs the command skills of the running release and updates the installed ones; see `{{CMD}} setup guide skills`. Without it, it changes no skill, and its next steps give `alignfirst skills install` while no command skill is installed. It prints the installed version, the launcher path, the recorded runtime and the report of the skills. When another `alignfirst`, or none, comes first on `PATH`, its next step gives the `PATH` line.

The store ignores the variable `ALIGNFIRST_HOME`; see "The AlignFirst home" in `{{CMD}} setup guide settings`.

A repeated `install` repairs the install: it records the runtime again, rewrites the launcher and the link, and, with `--with-command-skills`, updates the skills.

A successful install that links the launcher ends with this prompt, after any `PATH` and skill next steps. `--no-link` and `install <version>` omit it.

Restart your coding agent, open your project, and send:

> Run `alignfirst setup guide`. What can I set up?

### The `PATH` entry

`install` links `alignfirst` to the launcher, in the first match:

1. `~/.local/bin` or `~/bin`, whichever comes first in `PATH`.
2. A directory of `PATH` that holds an executable `brew`.
3. `~/.local/bin`, created when missing.

A candidate must be writable and hold no other `alignfirst`. The link of a global npm installation of AlignFirst is replaced. When `~/.local/bin/alignfirst` is another file, `install` fails: remove that file, or install with `--no-link`.

`--no-link` writes no `PATH` entry. The output then gives the launcher path, `~/.alignfirst/install/bin/alignfirst`, to link or call directly.

### The shell profile

When the first `alignfirst` on `PATH` is another one, or none, `install` puts the link's directory first on `PATH` through the shell profile. At a terminal, it asks `Add <dir> to your PATH in <profile> now? [Y/n]`. Enter, `y` or `yes` means yes; `n` or `no` means no; another answer asks again. It appends the line once, then prints it to run in the current shell. Without a terminal, such as when an agent runs it, `install` prints the line and the profile, and edits nothing.

The profile follows `$SHELL`:

| Shell | Profile | Line for `~/.local/bin` |
| --- | --- | --- |
| zsh | `${ZDOTDIR:-$HOME}/.zshrc` | `export PATH="$HOME/.local/bin:$PATH"` |
| bash on macOS | The first of `~/.bash_profile`, `~/.bash_login` and `~/.profile`, else a new `~/.bash_profile` | `export PATH="$HOME/.local/bin:$PATH"` |
| bash elsewhere | `~/.bashrc` | `export PATH="$HOME/.local/bin:$PATH"` |
| fish | `${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish` | `fish_add_path --path --move "$HOME/.local/bin"` |
| Other | `~/.profile` | `export PATH="$HOME/.local/bin:$PATH"` |

The macOS Terminal opens login shells. They skip `~/.bashrc` and read only the first of the three login files. Terminals elsewhere open non-login shells, which read only `~/.bashrc`. A login bash, such as over SSH, reads only the first existing file among `~/.bash_profile`, `~/.bash_login` and `~/.profile`, and reads `~/.bashrc` only when that file loads it. The default login files of Linux distributions do; otherwise, load `~/.bashrc` from that file. On macOS, `~/.local/bin` is missing from the default `PATH`. An app started from the Dock gets a minimal `PATH` and may ignore the shell profile, so a harness started this way may not find `alignfirst`. Start it from a terminal, or check its documentation.

### The runtime

The launcher runs the CLI with the runtime that ran `install` or `update`, recorded by its real path, and `install` prints it. A project's `.nvmrc` or a version manager's shim thus leaves the CLI unaffected. Calling `bunx` without `--bun` runs the CLI on Node.js when one is found and records Node.js. Run `bunx --bun alignfirst install` to record Bun. When the recorded runtime is gone, such as a removed Node.js version, the launcher falls back to `node` or `bun` on `PATH`, according to the recorded kind; `{{RUNNER_CMD}} install` records the current one.

The store installs releases with the runtime's package manager: npm under Node.js, or Bun under Bun. With npm, `install` and `update` also check the registry signatures, and fail when a signature is invalid or cannot be checked, such as with a company mirror that provides no signing keys. Both commands have a `--skip-signature-check` option, which skips the check for one call. It serves a trusted registry that provides no signatures. Use it only when the user asks for it, and never propose it: report the error instead. An invalid signature or attestation means that a package may have been tampered with. A background update always runs the check.

## Settings

`install` sets two root keys of `{{ALIGNFIRST_HOME}}/settings.json` to `true`, each only when it is absent. An explicit `false` stays.

- `autoUpdate` — the installed CLI updates itself in the background, at most once a day. A global pin suspends it.
- `preferInstalled` — a call through a package runner, such as the runner form of the project files, runs the installed CLI. A prerelease launched through a package runner runs itself.

## Update

`{{CMD}} update` adds the `latest` release, makes it the default and records the runtime again. It then prunes the store: it keeps the default, the previous default, the global pins and the releases used in the last 30 days. It runs `skills update` from the incoming release even if the CLI was already current. That release refreshes the skills or reports any ownership conflict; see `{{CMD}} setup guide skills`.

If a global pin selects a different release, `update` leaves the skills unchanged. The pins of every AlignFirst home count; see "The AlignFirst home" in `{{CMD}} setup guide settings`.

With `autoUpdate`, a call can start this update in the background once a day. Its output goes to `~/.alignfirst/install/update.log`.

## Pinned releases

A pin selects a release of the store, fetched on first use; see `{{CMD}} setup guide pin`. `{{CMD}} install <version>` adds an exact release to an existing install in advance, and changes nothing else.

## Uninstall

`{{CMD}} uninstall` removes the skills that AlignFirst manages, the `PATH` entry, the store and `preferInstalled`. The CLI is then gone for every AlignFirst home of the OS account. The other settings, `autoUpdate` included, the other files of `{{ALIGNFIRST_HOME}}/` and the shell profile stay. The skills that another tool manages stay too; see `{{CMD}} setup guide skills`.

## Diagnose

`{{CMD}} doctor` shows the install with its default release and launcher, and the two settings. It reports a missing recorded runtime, an `alignfirst` missing from `PATH` with the line for the shell profile, a link that no longer runs the launcher, with the file to remove when it blocks the repair, an `alignfirst` on `PATH` that is not the launcher, and the error of a failed background update.

| Path under `~/.alignfirst/install/` | Content |
| --- | --- |
| `current-version` | The default release |
| `releases/<version>/` | One release |
| `bin/alignfirst` | The launcher |
| `install.json` | The recorded runtime and `PATH` entry |
| `update.log` | The output of the last background update |

- `alignfirst` not found: the link is gone, or its directory is missing from `PATH`. For a gone link, run `{{RUNNER_CMD}} install`. Otherwise, add the line that `doctor` prints to the shell profile, then open a new shell. A harness started from the macOS Dock may still miss it: start the harness from a terminal.
- Another `alignfirst` on `PATH`, such as a global npm install, shadows the launcher. Remove it, or move the link's directory earlier in `PATH`. When the profile already holds the line, a later line of the profile may put the other directory first: move the AlignFirst line below it.
- A missing runtime, default or release: run `{{RUNNER_CMD}} install`.
