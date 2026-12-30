---
title: Pi Extensions
summary: The maintainer's map of `@alignfirst/pi-jobs`, the harness protocol it shares with `alignfirst code`, and its checks.
read_when:
  - changing `@alignfirst/pi-jobs` or the Pi adapter of `alignfirst code`
  - testing Pi subagents or background jobs
---

# Pi Extensions

[`@alignfirst/pi-jobs`](../packages/pi-jobs/README.md) is a Pi extension with two tools over one job registry per session. `subagent` runs isolated Pi children. `background` runs shell jobs and manages the jobs of both kinds. It needs neither AlignFirst nor git. Its README is the reference for the tools, their bounds, the ownership rules and the harness protocol. This document holds what a maintainer needs beside it.

## Modules

| File | Role |
| --- | --- |
| `index.js` | The published entry of `pi.extensions`. It forwards `dist/index.js`. |
| `src/index.ts` | Registers the tools, creates a registry per session and retires it with its owner. |
| `src/jobs.ts` | The registry: shell jobs, subagent children, limits, `wait`, pauses, stops and cleanup retries. |
| `src/completion.ts` | The notices: held during a run, sent at its settlement, carried by the next prompt under a harness. |
| `src/background-tool.ts` | The `background` actions and their results. |
| `src/subagent-tool.ts`, `src/run.ts` | The `subagent` tool, its parameters and its results. |
| `src/agents.ts` | Profile discovery and the bundled `default` profile. |
| `src/pi-process.ts` | The subagent runner: one Pi child in RPC mode, driven by the harness loop. |
| `src/json-output.ts` | Parses Pi's RPC records into the answer and the usage. |
| `src/harness-loop.ts` | The decision rule of a harness. |
| `src/process-tree.ts` | Owned process groups and the cleanup of their descendants. |
| `src/output-buffer.ts`, `src/render.ts` | Bounded shell output and the TUI display. |

## Harness protocol

A harness runs Pi in RPC mode and keeps it alive while jobs hold the run. The README defines the protocol for authors of other wrappers. Two harnesses implement it, with different wake rules:

| Harness | Wake turns | When it wakes Pi |
| --- | --- | --- |
| The subagent runner, `packages/pi-jobs/src/pi-process.ts` | 10, then the child pauses. `continue` grants more turns. | Once no job runs. |
| The Pi adapter of `alignfirst code`, `packages/alignfirst/src/harness/pi/pi-agent.ts`, for an agent and an assistant alike | Unlimited | At each ended job, even while other jobs run. |

`harness-loop.ts` exists twice, byte for byte: in `packages/pi-jobs/src/` and in `packages/alignfirst/src/harness/pi/`. `packages/pi-jobs/test/harness-loop.test.ts` fails when they differ, so edit both together. A shared package would need another npm name, and `alignfirst` cannot depend on a Pi extension without npm installing Pi as its peer.

## Integration with the AlignFirst Assistant

A persistent Pi assistant delegates through `alignfirst code`, started as a `background` shell job, never through a direct `subagent` call. AlignFirst owns the adapter, the prompt, the worktree and the run identity. The assistant's instructions are the partials of `packages/alignfirst/templates/harness/pi/`, which the guides include.

The CLI never checks the extension when it launches Pi: that would cost a `pi list` per run. `alignfirst doctor` checks it instead, through the inspection of the Pi adapter (`packages/alignfirst/src/harness/pi/pi-jobs-check.ts`). The inspection runs `pi list --no-approve` once per distinct environment of the enabled `pi` profiles. It warns unless the `package.json` of an installed user package names `@alignfirst/pi-jobs`. The warning gives the install command for the profile's Pi directory, from the shell that runs doctor. When a profile `env` sets that directory or `HOME`, it names the variable and omits its value.

A Pi coding child runs under the Pi adapter, a harness, so its own subagents and jobs keep it alive. See [Coding Agents](assistant-coding-sessions.md#coding-agents).

## Supported and tested baseline

The package requires Node.js 22.19.0 or later and Pi 1.8.0 or later. Its peer ranges are `*`, as Pi's package rules ask, so they enforce neither the Pi minimum nor future versions. The checks last passed on these versions:

| Pi | Platform | Checks |
| --- | --- | --- |
| 1.10.0 | Linux, Node 26 | The unit suites of `pi-jobs` and `alignfirst`, the `pi-jobs` integration suite, the offline helper suite of `openclaw-assistant-tests`, the release smoke |
| 1.9.0 | Linux, Node 26.13.1 | The same, plus the `alignfirst` integration suite and the OpenClaw template checks |
| 1.3.0 | Linux, Node 22.23.3, 24.22.0 and 26.8.1 | The deterministic package and host tests |

The live acceptance has not run on `pi-jobs`. The Node 22.19.0 floor itself has not been exercised. macOS and Windows through WSL are supported targets that no check has exercised. Native Windows is refused before launch.

## Checks

Run the [maintainer checks](../packages/pi-jobs/README.md#maintainer-checks) of the README. A change to `harness-loop.ts` or to the Pi adapter also needs `npm test --workspace alignfirst`.

### Release smoke

After the builds, `npm run release:smoke` checks the packed tarballs in disposable installs. It installs the CLIs without Pi, then `pi-jobs` in a Pi install at the version `PI_HOST_VERSION` of `scripts/release-smoke.mjs`. It checks that the tarball bundles no copy of Pi or of the CLI. `scripts/pi-packed-smoke.mjs` then loads the extension through Pi's public loader, with a scripted provider that rejects the network. It makes one subagent call, and one background start followed by a `wait`. Only the npm installs need the registry. `npm run ci:publish` runs it before every publication.

### Live acceptance

The live scripts make model requests, so they stay outside `npm test`, CI and the release smoke. Each needs the builds and the `--run` flag.

```sh
node scripts/pi-live-acceptance.mjs --run
```

It installs the packed artifacts in a disposable Pi home and runs the cases of `scripts/pi-live-runner.mjs`. It needs `PI_ACCEPTANCE_MODEL`, a `provider/model` selector, from the environment or the git-ignored `scripts/.env`, and an existing credential for that provider. `PI_ACCEPTANCE_CASE` selects one case. The terminal lifecycle probe needs Linux and Python 3. The sanitized evidence stays in the printed directory.

```sh
node scripts/assistant-live-acceptance.mjs --run --profile <name> [--scenario <watch|question>]
    [--model <model>] [--effort <level>] [--long-wait <duration>]
```

It runs a non-interactive assistant of any harness in disposable Git projects, through a shim of this repository's build. The [AlignFirst home](alignfirst-home.md) is a throwaway directory with a copy of the account's `settings.json`, which holds the profile. The script keeps the real `HOME`, with the installed harness, its login and, for Pi, the installed `@alignfirst/pi-jobs`. The session files stay in the printed directory.

| Scenario | What passes | Cost |
| --- | --- | --- |
| `watch`, the default | Two coding runs with a command watch between them. The second run needs a value that only the watch's event brings, after `--long-wait` (`2h` by default). | The assistant's turns and two short coding runs |
| `question` | Two assistants without a question channel ask in their report and end waiting for an answer. The second, resumed with the answer, ends done. | Three short assistant runs |

### Manual checks

A check that runs `alignfirst` follows [Live Test of a Development Build](alignfirst-home.md#live-test-of-a-development-build). For Pi, use a disposable `HOME`, disposable Pi settings and session directories, and explicitly loaded extensions. Leave the installed extensions and the global trust and settings untouched, and keep credentials out of test discovery. Link `auth.json` as the live script does: a copy would refresh an OAuth token on its own and invalidate the user's login.
