---
title: Pi Extensions
summary: The `@alignfirst/pi-jobs` package, its ownership boundary, the harness protocol that keeps Pi alive while jobs run, and regression checks.
read_when:
  - changing Pi subagent dispatch, background jobs, cleanup or completion notices
  - changing the harness protocol, wake turns or either copy of `harness-loop.ts`
  - integrating a persistent Pi assistant or a headless Pi coding child
  - testing or packaging the Pi extension
---

# Pi Extensions

[`@alignfirst/pi-jobs`](../packages/pi-jobs/README.md) is an installable MIT package that extends Pi without requiring AlignFirst or git. Its sources live in `packages/pi-jobs/src/`. One extension registers two tools over one job registry per session:

- `subagent` runs an isolated Pi child, one task per call, with a bundled `default` profile and optional profiles. The call waits for the child, or, with `background: true`, returns a job handle once the child has started.
- `background` runs attached shell commands with prompt startup acknowledgement, bounded output, `wait`, a job status line, a readable display and native completion turns. Its handle actions apply to shell jobs and subagent jobs alike.

The package declares only root `index.js` in `pi.extensions`. That published file forwards the default factory from compiled `dist/index.js`, keeping Pi's compact npm-source labels free of `:dist`. Imported Pi libraries and TypeBox are host peers, not bundled runtime copies. Public schemas, output bounds, examples and provenance are maintained in the README. `src/run.ts` defines the `subagent` parameters and results; `src/background-tool.ts` defines the action union and results. The package installs no profiles or skills. Disable an existing local `subagent` implementation explicitly before loading the package; keep user profiles.

## Registry and limits

`src/jobs.ts` holds the registry. Each session allows four live subagent children, foreground and background together, eight live shell jobs, and 32 retained records of both kinds. A launch beyond a limit is refused, foreground or background: a queue would deadlock when paused children hold every slot. A foreground child has no handle and leaves no record, unless it pauses: it then becomes a job. It counts against the record limit while it runs, so its adoption never exceeds it.

A shell job started with `unref: true`, such as a dev server, is skipped by a `wait` without `ids` and never holds a harness run. Outside a harness it still sends its notice, and it stops with the session like any job.

An omitted `agent` selects the bundled profile `default`, with the tools `read`, `bash`, `edit`, `write` and `background`. A user or project profile named `default` replaces it.

## Integration boundary

[The AlignFirst Assistant](assistant-architecture.md) chooses the child adapter, protocols, prompt, worktree and durable run identity. A persistent Pi assistant launches ordinary `alignfirst code new/resume ... --quiet --meta <unique-run-key>` through `background`. The assistant retains the original worktree, generic handle, unique key, exact resolved run-file path and child conversation ID separately. On a completion notice it checks handle ownership, then retrieves `code status <exact-file> --result`, resolving by the unique meta key only when the path is not yet known. The CLI owns companion resolution and reconciliation. Result-only output excludes the transcript but has no numeric final-text cap.

The assistant's harness and the agent's harness are independent. The assistant never replaces `alignfirst code` with a direct `subagent` call. A Pi coding child can use subagents and background jobs with normal provider configuration and saved project trust. `alignfirst code` runs it as a harness, so it keeps running while its jobs run. Installing the `alassistant` skill supplies instructions only. See `npx -y alignfirst setup guide coding-agent-assistant`.

## Harness protocol

A harness runs Pi in `--mode rpc` with `PI_JOBS_HARNESS=1`, sends the task as a `prompt`, and keeps Pi alive while jobs hold the run. There are two: the subagent runner (`src/pi-process.ts`) and the Pi adapter of `alignfirst code`. The extension removes the variable from the environment of shell jobs and sets it for every subagent child.

Under the variable, the extension never starts a turn. Its status under the key `jobs` becomes a JSON record such as `{"running":2,"ended":1}`, emitted at every change and cleared at retirement. `running` counts the running jobs with a handle, except `unref` jobs and jobs whose cleanup failed. `ended` counts the jobs with a handle, except `unref` ones, whose completion or pause notice the model has not received.

Pi reads its input only after the startup handlers of its extensions. Each harness first sends `get_state`; a dialog that arrives before the answer comes from a startup handler, which nobody can answer, and the harness stops Pi. An extension that hangs at startup without a dialog is not detected: the user's cancellation stops it.

The decision rule lives in `harness-loop.ts`, a file without imports. It answers dialogs with a cancellation and tracks runs from `agent_start` to `agent_settled`. Once a run has settled, it waits while `running` is above zero, asks for a wake turn while `ended` is above zero, and finishes otherwise. Without the status record, it finishes at the first settlement, as one-shot Pi does. Both harnesses allow ten wake turns. For an assistant run, the Pi adapter of `alignfirst code` passes two options. `wakeTurns: Infinity` lifts the cap: the loop never counts it down to zero. `wakeWhileRunning` makes the loop ask for a wake turn as soon as a job has ended, while others still run: a dispatcher keeps `watch next` running, and the exit of an assistant must still reach it. Their wake prompts use `streamingBehavior: "steer"`: on an idle Pi it starts a run, and it joins a run that another extension has just started instead of being refused.

The file exists twice, byte for byte: `packages/pi-jobs/src/harness-loop.ts` and `packages/alignfirst/src/code/harness-loop.ts`. `packages/pi-jobs/test/harness-loop.test.ts` compares them; edit both together. A shared package would need another npm name, and `alignfirst` cannot depend on a Pi extension without npm installing Pi as its peer.

### Subagent children

The runner launches `pi --mode rpc --no-session` and, after the `get_state` handshake, sends the task as one `prompt` inside the `Task:` envelope. A task or wake prompt that Pi refuses, or that an input hook reports as `handled`, starts no run and fails the child. The answer is the latest nonblank assistant text, and usage sums every run; a run whose final message is blank still fails. Usage is appended on a best-effort basis: a failed session write leaves the child's end intact.

When a wake turn is due and none remains, the child pauses. It takes status `paused`, stays alive and idle, keeps its slot, and sends one notice like an end. A foreground call returns at once with the `id` and the latest answer. `background` action `continue` grants more wake turns, ten by default. `steer` sends a message in its own envelope, as a `prompt` with `streamingBehavior: "steer"` and its own command id, and returns once Pi has accepted it; a refusal fails the call alone. On an idle child it starts a turn that takes no wake turn. A steered paused child resumes as `running` with no wake turn left, and the loop leaves its pause at the next `agent_start`: the child ends, or pauses again, with a notice either way. The runner reports each pause and resume to the registry as it reads Pi's records, so a reply and the next pause in one stdout chunk keep their order. An interrupted `steer` call stops waiting, and the runner still handles Pi's reply. Cancellation keeps the process-tree stop.

The Pi adapter of `alignfirst code` finishes at the cap instead: see [Coding Agents](assistant-architecture.md#coding-agents).

## Runtime ownership and cleanup

Loading only registers capabilities. Work belongs to the active runtime, session and tree branch. Retirement invalidates authority before asynchronous cleanup; late callbacks cannot submit new notices for the replacement owner. An ordinary parent turn ending leaves accepted jobs running. A foreground `subagent` call waits for its child, and interruption cancels that child; `stop` cancels a background child. An interrupted `wait` leaves its jobs running. Interrupted startup cancels unacknowledged background work.

Shutdown, session replacement, reload and successful navigation to a different tree point stop owned work. Merely opening or cancelling the tree picker does not stop it. Commands must stay attached; no daemonization or detachment is supported. Cleanup sends TERM immediately, escalates after a shared five-second graceful window, and awaits bounded direct-child reaping and pipe draining. Jobs stop concurrently. Incomplete cleanup remains an explicit error with retained ownership for retry, not a successful cancellation. A job whose cleanup fails after it exited sends a notice carrying the error, so a harness wakes the model instead of exiting. Until the retry succeeds, both tools refuse new launches, as they do after `session_shutdown`. Crash/SIGKILL recovery and deliberately escaped daemons are outside the guarantee.

`src/process-tree.ts` supervises observable attached descendants and retained process groups, including Pi's separately grouped bash work; `test/process-tree.test.ts` runs its conformance suite. On Linux it reads the process table from `/proc` and skips processes being reaped or unreadable, as `ps` does; `ps` serves macOS only. This is process ownership, not an OS sandbox.

## Notices are not workflow completion

Natural background completion attempts one small native `sendMessage` with `triggerTurn: true`, only while Pi is idle. A job that ends during a run keeps its notice locally until this extension's `agent_settled` handler, which sends the held notices as one message. Pi reports idle before settlement handlers run, so the extension tracks the run itself from `agent_start`. An aborted run holds its notices until the next turn, which a user prompt or a later completion starts. Under a harness, the extension starts no turn: notices stay held, and the next prompt, usually the harness's wake prompt, carries them. The notice carries origin and handle metadata, not full commands, delegated prompts or logs. It is a wake hint, not an acknowledgement that the model consumed it. Validate the handle with `background` status before taking workflow action; unknown/retired handles or inactive origins authorize none. While a `wait` awaits a job, its notice is held. A job that `wait` reports as ended sends no notice. Without `ids`, `wait` also returns the jobs whose notice is still held, so a run collects short jobs at no extra turn. It reserves launches not yet acknowledged, and one timeout covers acknowledgement and completion.

During standalone manual compaction and navigation, unsafe handoffs remain **local pending notices**. Failed/cancelled navigation has no public terminal event, so held notices can wait for a later ordinary turn, even after navigation or compaction has ended. That turn receives retained notices as context without another requested turn. Teardown discards local notices; there is no replay after reload.

Once submitted, a message is **Pi-owned** and starts its turn at once. The extension cannot retract it and never rewrites native queues. There is no exactly-once delivery, retry timer or autonomous continuation guarantee. A one-shot print/JSON Pi process without a harness exits rather than remaining available for background reporting; such a run collects its jobs with `wait` before it ends. A harness keeps Pi alive until no job holds the run, within its wake turns.

## Supported and tested baseline

The package requires **Node.js 22.19.0 or later** and **Pi 1.8.0 or later**. The checks of the merge into `pi-jobs` and of the harness protocol ran on **Linux / Node 26.13.1 / Pi 1.9.0**: the unit and integration suites of `pi-jobs` and `alignfirst`, the OpenClaw template checks, the offline helper suite of `openclaw-assistant-tests` and the packed release smoke. On Pi 1.10.0, the same unit suites, the `pi-jobs` integration suite, the offline helper suite and the packed release smoke passed again. The live acceptance has not run on the merged package; it last passed with Terra on the two former packages, on the same versions. Earlier Pi 1.3.0 deterministic package/host tests ran on **Linux**, **Node 26.8.1**, **Node 24.22.0** and **Node 22.23.3**, with local scripted providers. The exact Node 22.19.0 floor has not been exercised. macOS and Windows through WSL are supported targets awaiting platform acceptance; native Windows is refused before launch. Host peer ranges of `*` follow Pi packaging rules; they neither enforce the Pi 1.8.0 minimum nor certify future versions.

The deterministic suites cover public tools, bounded results, ownership races, real descendants, headless subagents, native idle/busy delivery, lifecycle replacement, the harness loop, and actual Pi in RPC mode under `PI_JOBS_HARNESS` with a child that takes a wake turn. Cross-product tests launch the real AlignFirst CLI through the packed extension, with controlled child streams and companion-backed worktrees.

Historical live acceptance with Terra exercised headless single/parallel delegation, idle and busy completion without further human input, quiet AlignDev Pi children, exact result retrieval and dependent verification, out-of-order worktrees, question relay, authentication failure and explicit cancellation without coding retry. Real terminal quit and `/reload` checks verify cleanup after a model-launched job. These observations establish the tested workflow, not general model obedience. Pi work does not certify or migrate the outstanding Claude/Codex/OpenClaw completion paths.

## Archived headless feasibility research

B7's five native Pi 1.3.0 settlement characterization checks used a test-only SDK extension, not the shipped background extension. Their exact reproducers from commit `66c87aa`, prerequisites and manual reproduction notes are preserved with the ticket evidence in `.plans/side-25/b7-native-settlement-reproducers/` in the separate work-files repository. They are outside active package tests and published artifacts.

The harness loop supersedes B7's in-Pi hold: nothing waits inside Pi, and the harness keeps the RPC process alive while jobs hold the run.

## Checks

From the repository root:

```sh
npm run build
npm test --workspace @alignfirst/pi-jobs
npm run test:integration --workspace @alignfirst/pi-jobs
npm run typecheck --workspace @alignfirst/pi-jobs
npm run lint --workspace @alignfirst/pi-jobs
```

A change to `harness-loop.ts` or to the Pi adapter also needs `npm test --workspace alignfirst`.

`packages/pi-jobs/test/integration/assistant-integration.test.ts` runs through `test:integration` and packs the prebuilt extension. Complete the root `npm run build` first, including for filtered files. Integration preflight checks provisioning only; rebuild after source changes. It exercises exact companion files and quiet results for out-of-order worktrees, and a stop that reaps a TERM-resistant coding child. Fixture-local executables reject accidental npx/registry fallback.

After builds, run the packed-distribution gate:

```sh
npm run release:smoke
```

It installs the CLI tarballs without Pi, then installs the `pi-jobs` tarball in a disposable Pi install at the test driver's pinned version and checks that it bundles no host or CLI copy. `scripts/pi-packed-smoke.mjs` loads the extension through Pi's public resource loader and runtime, with a network-rejecting scripted provider. It checks for load errors and side effects, and that the one extension registers exactly `background` and `subagent`. It then makes one subagent call, and one background start followed by a `wait`. The drivers make no external model requests; only npm installation needs registry access.

Live tests stay outside `npm test`, CI and release smoke. Opt in explicitly after builds:

```sh
node scripts/pi-live-acceptance.mjs --run
```

The runner packs and installs disposable artifacts, the `pi-jobs` tarball included, resolves the required `PI_ACCEPTANCE_MODEL` selector from Pi's catalog and checks existing authentication. The selector comes from the environment or, failing that, from the git-ignored `scripts/.env`. A missing selector, an unavailable model or a missing credential fails the command. The disposable Pi home links `auth.json` to the user's real file, so a token refresh during the run updates the user's login under Pi's lock; a copy would refresh on its own and invalidate that login. The runner strips the variables of the harness that launched it, such as `CLAUDECODE`, and removes the isolated installation in `finally`. Sanitized evidence is retained in the printed directory. The terminal lifecycle probe requires Linux and Python 3. The `subagents` group makes one call, then two concurrent calls, both directly and from a headless parent that issues the two calls in one message. To repeat one group, set `PI_ACCEPTANCE_CASE` to `subagents`, `ordinaryCompletion`, `assistant`, `failureCancellation` or `cliLifecycle`.

A second live script checks a non-interactive assistant of any supported harness, a Pi one included. Opt in the same way, after builds:

```sh
node scripts/assistant-live-acceptance.mjs --run --profile <name> [--scenario <watch|question|route>]
    [--model <model>] [--effort <level>] [--long-wait <duration>]
```

Every scenario runs with a profile of `~/.alignfirst/settings.json`, in disposable Git projects, through a shim of this repository's build. The real `HOME` stays, with the installed harness, its login and, for Pi, the installed `@alignfirst/pi-jobs`. The script strips role and harness session variables but preserves native configuration directories, including `GROK_HOME`. `--model` and `--effort` replace the profile's defaults. The session files stay in the printed evidence directory; the projects, the watches and the activity records are removed.

- **`watch`**, the default. A non-interactive assistant makes two coding runs and waits on a command watch between them. The script writes a fresh value into the watched file once the long wait has passed: `--long-wait`, `2h` by default. The second coding run asks for that value, which only the watch's event carries. The scenario passes when each coding run returned its word, the report holds the new value and the watch is gone. It costs the assistant's turns and two short coding runs.
- **`question`**. Two non-interactive assistants run in two projects without a question channel. The first receives a change request without a ticket ID, in a project under the default `assistant.newTicket` mode, `ask`, and without access to a tracker. The second works under project instructions that say to ask the user for a value. Each one must leave its question in its report and end with `Outcome: waiting for an answer`. The script then resumes the second with the answer, a word drawn at that moment: the run must end with `Outcome: done` and its report must hold the word. It costs three short assistant runs.
- **`route`**. It needs a Claude Code profile. The script starts three headless Claude Code sessions, which render as interactive, each with its opening: the text of the `aldispatcher` skill, the text of `alassistant` with a request that names three tickets, and the text of `alassistant` alone. The shim logs every call. The script stops a session at its first `assistant guide <topic>` call after the entry guide, or after five minutes. The expected topics are `dispatcher`, then `working-session` twice. It costs the first two turns of three sessions.

Use disposable HOME and Pi settings/session directories and explicitly loaded extensions. Do not modify installed extensions, global trust/settings or expose credentials to test discovery. For a manual check, link `auth.json` the same way; never copy it. Follow [Releasing](releasing.md#adding-a-package-name) for the owner's new-name bootstrap and trusted-publisher prerequisites; documentation does not authorize publication.
