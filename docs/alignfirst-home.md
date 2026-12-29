---
title: AlignFirst Home
summary: The directory that holds the state of the CLI, how `ALIGNFIRST_HOME` moves it, and the live test of a development build.
read_when:
  - testing a development build live
  - changing where a family of AlignFirst files lives
  - changing how the sessions that the CLI launches find their AlignFirst home
---

# AlignFirst Home

The AlignFirst home is the directory that holds the settings and the state of the CLI. The variable `ALIGNFIRST_HOME` names it. Without the variable, it is the default home, `~/.alignfirst`.

A second AlignFirst home isolates AlignFirst and leaves `HOME` alone, so the coding agents keep their logins. It serves the [live test of a development build](#live-test-of-a-development-build), and separate instances for separate contexts of one person. The setup topic `settings` ("The AlignFirst home") is the user reference.

Paths are relative to `packages/alignfirst`.

## Two Scopes

| Scope | What it holds |
| --- | --- |
| The AlignFirst home | The settings and the global assistant instructions, the [assistant store](assistant-architecture.md#the-assistant-store), the [watches](watch-architecture.md#records), the [activity records](assistant-runs.md#live-registry), the locks and [logs](dispatcher-supervisor.md#log) of the dispatchers, the machine identity, the [companions](companion-directories.md) and their registry |
| The OS account | The [install store](cli-installation.md#store) and its lock, the launcher, the `PATH` entry, the shell profile, the [managed skills](agent-skills.md#skill-management) |

The install store is in `~/.alignfirst/install/`, whatever the variable. Each AlignFirst home selects its release in that one store, through the `cliVersion` of its settings.

What is shared obeys the settings of every AlignFirst home of the account (`accountHomes`, `src/install/account-homes.ts`):

- The pruning keeps the release that each `cliVersion` pins.
- The [managed skills](agent-skills.md#release) obey each `cliVersion` and each `manageSkills`, and are linked into the Claude directories of the profiles of all homes.

The default home cannot find the others by itself. The first store-mode call under the variable therefore records its home in the store (`recordAccountHome`). A home whose directory is deleted holds no settings, so it no longer counts.

## Resolution

`main` resolves the AlignFirst home once per call, before the release resolution (`src/alignfirst-home.ts`). Every function that builds a path in it takes the result from the command context.

- The value is an absolute path. The CLI expands no `~`, and any other value fails every command.
- An empty value counts as unset. So does a value that names the default home, also through a link.
- The AlignFirst home is the real path of the value, with its links followed.

A release before 0.38 ignores the variable, and would use the default home. The [release resolution](cli-installation.md#release-resolution) therefore hands no call under the variable over to such a release. A pin-exempt call goes on in the running release, and any other call fails.

## Propagation

A session that the CLI launches receives the variable only when the AlignFirst home of its launcher came from it. `buildAgentEnv` (`src/code/run-agent.ts`) removes the inherited value, and the required layer sets the resolved one. A profile can neither set nor remove it. The other child processes of the CLI inherit the variable as it is.

The rule has three consequences:

- A user who never sets the variable never meets it. A wrapper or a test that isolates through `HOME` alone keeps working.
- In a session that has the variable, it wins over `HOME`. A wrapper that isolates through `HOME` must unset it too. The suites and the scripts of this repository do so through `scripts/test/isolate-alignfirst-home.mjs`.
- An agent whose profile sets another `HOME`, under a launcher on its default home, uses the default home of its own `HOME`.

### From the Shell to the CLI

The variable must reach the first `alignfirst` process. Two launchers have an environment of their own:

- A shell inside a running tmux server gets the environment of the server. Set the variable inside that shell.
- A systemd unit needs the variable in its own environment.

### Harness Probes

Each harness must pass the variable on to the commands of its agent. On 2026-12-29, an agent run under a second AlignFirst home printed the variable from a shell command:

| Harness | Version | Result |
| --- | --- | --- |
| `claude` | 2.1.358 | Passed |
| `codex` | 0.180.0 | Passed |
| `pi` | 1.12.0 | Passed |
| `agy` | 1.6.5 | Passed, with `skipPermissions`. Its normal permission mode denied the command. |
| `grok` | 2.0.25 | Not probed: the account had reached its weekly usage limit |

## Safeguard on the Assistant Store

An upgrade of the store is final: an older release refuses the new schema, and a running dispatcher then stops. A source build, which runs from its checkout, therefore refuses to create or upgrade the store of the account's default home (`assertMayUpgrade`, `src/store/database.ts`). It opens a store that already has its schema.

A source build is a package that holds `src/` beside `dist/`. The release smoke test (`scripts/release-smoke.mjs`) fails when the packed CLI ships `src/`.

The protected store lies under the home that the OS records for the account, whatever `HOME` says. The comparison uses real paths, so it sees through links. Four cases escape it, as accepted limits:

- The OS records no home for the account.
- The account works under a `HOME` that differs from the recorded home. The store under that `HOME` is unprotected.
- The store is reached through a link whose target does not exist yet.
- The store is a hard link to the one of the account.

It protects the store alone. A source build still writes the other files of the default home, so a live test needs a directory of its own.

## Live Test of a Development Build

Run these commands from the root of the repository, in the shell of the test:

```sh
npm run build
export ALIGNFIRST_HOME="$(mktemp -d)"
bin="$(mktemp -d)"
ln -s "$PWD/packages/alignfirst/bin/alignfirst.mjs" "$bin/alignfirst"
export PATH="$bin:$PATH"
alignfirst doctor
```

1. **The directory.** It is new for each test. Its companion registry is empty.
2. **The settings.** Write a `settings.json` in it, or copy the existing one. In a copy, a relative path resolves against the new directory, and a `cliVersion` other than the version of the build fails most commands.
3. **The build, first on `PATH`.** The agents then call it too. `node_modules/.bin` does not serve: the CLI removes it from the front of the `PATH` of the sessions it launches. They would then call the installed release.
4. **The check.** `doctor` names the build on its `CLI` line, and the directory with `ALIGNFIRST_HOME` on its `AlignFirst home` line.
5. **The projects.** Work on scratch projects only.

A test of `install`, `update`, `uninstall` or `skills` also needs a throwaway `HOME`, since these commands act on the OS account.

## Limits

- **One AlignFirst home per repository.** Each AlignFirst home has its own store and its own dispatcher locks, so nothing stops two homes from running two dispatchers on one start place.
- **Session records.** The machine identity belongs to the AlignFirst home, so a session record written under another home counts as the record of another machine. When its process dies and leaves it `running`, only its own home [seals it](assistant-coding-sessions.md#the-session-file).
