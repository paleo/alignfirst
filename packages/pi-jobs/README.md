# @alignfirst/pi-jobs

Two Pi tools in one extension, over one job registry per session. `subagent` runs Pi subagents with separate contexts and includes a generic `default` profile; a call waits for its child, or runs it in the background as a job. A child keeps running while its own jobs run. `background` runs non-interactive shell jobs and manages the jobs of both kinds: start returns an opaque handle after OS spawn acknowledgement, Pi can continue the conversation while a job runs or wait for it, and natural completion requests a turn once Pi is idle. The package works without the AlignFirst CLI.

## Install

```sh
pi install npm:@alignfirst/pi-jobs
```

It replaces `@alignfirst/pi-background` and `@alignfirst/pi-subagent`. First remove those that `pi list` shows, or both tool names are registered twice:

```sh
pi remove npm:@alignfirst/pi-background
pi remove npm:@alignfirst/pi-subagent
```

Requires Pi 1.8.0 or later and Node.js 22.19.0 or later. See the [supported and tested baseline](https://github.com/paleo/alignfirst/blob/main/docs/pi-extensions.md#supported-and-tested-baseline) for Pi compatibility and checks not rerun after the dependency upgrade. macOS and Windows through WSL are supported targets but have not been exercised here. WSL uses the Linux path; native Windows is refused before process launch. Host peer ranges are `*` under Pi's package rules; they do not certify future Pi versions.

If an existing local extension already registers `subagent`, disable it explicitly with `pi config` before installing this replacement. This includes a local `~/.pi/agent/extensions/subagent` example or symlink. Keep your profiles; this package does not overwrite them. Do not load both implementations.

Reload Pi after changing extensions. Pi refuses `/reload` while a response, and so a subagent, runs.

The package declares root `index.js` as its sole Pi extension entry. It forwards the default factory from compiled `dist/index.js`, so Pi displays the npm package label without `:dist`. Loading starts no process or timer. Installation and loading do not install profiles or skills.

## `subagent`

### One task per call

Each call runs one assignment. An omitted `agent` selects the bundled `default` profile.

```json
{ "task": "Inspect the parser and report its edge cases.", "thinking": "low" }
```

A call accepts `task` and the optional `agent`, `cwd`, `model`, `thinking`, `agentScope`, and `background`. Blank tasks, names and models, and unknown fields are errors. A relative cwd resolves from the parent's cwd; it changes execution, not profile discovery.

For parallel work, the model issues several `subagent` calls in one message: Pi runs sibling tool calls concurrently. At most four children run at once per session, foreground and background together. A further call is refused, foreground or background; the model sends it again once a child has ended. A child whose cleanup failed keeps its slot until its cleanup succeeds. For a chain, the model makes sequential calls and passes the previous answer into the next task.

Model precedence is call override → profile model → parent provider/model. Thinking precedence is call override → parent thinking, independently of model. Thinking accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`; Pi may clamp it to the model's capabilities. Settings are snapshotted at dispatch. Model selectors pass directly to Pi.

### Background subagents

With `"background": true`, the call returns once the child process has started, with the job `id`, status `running`, an empty `output` and zero usage. The child is then a job of the `background` tool: it ends with a completion notice, and the handle actions apply to it. A launch that fails before the child process starts returns its failed result, without `id`. Aborting the call before it returns cancels the launch; aborting it afterwards leaves the job running.

A foreground child has no handle: it appears in no list, wait, notice or status line, and leaves no record once its call returns. A child that pauses is the exception: it becomes a job. A foreground child therefore counts against the 32 records while it runs.

### Wake turns, `paused`, `continue` and `steer`

A child keeps running while its own `background` jobs run. When its turn ends with jobs still running, it waits for them, then takes one wake turn that receives their notices. A wake turn can start new jobs, so this repeats.

After ten wake turns, a child that is due another one pauses instead. It reports status `paused`, stays alive and idle, and keeps its slot. A pause is an outcome like an end: a background child sends a notice, and `wait` reports it once. A foreground call returns at once with status `paused`, the `id` and the latest answer; the child stays behind as a background job.

The `background` tool drives a paused child:

```json
{ "action": "continue", "id": "c710e799-2adf-4e40-a514-51a26bdd3631", "turns": 5 }
```

`continue` grants `turns` wake turns, 10 by default, and returns the job with status `running`. `stop` ends the child.

```json
{ "action": "steer", "id": "c710e799-2adf-4e40-a514-51a26bdd3631", "message": "Skip the slow suite." }
```

`steer` sends a message to a running or paused child and returns once Pi has accepted it. During a run, Pi delivers it after the current tool calls; an idle child starts a turn at once. That turn takes no wake turn. A paused child resumes with status `running` and no wake turn left: once its turn settles, it ends, or pauses again while its jobs leave work. A message that Pi refuses, for example during a compaction, fails the `steer` call and leaves the child unchanged. An interrupted `steer` call stops waiting; Pi may still deliver the message.

### Profiles and trust

The `default` profile uses `read`, `bash`, `edit`, `write`, and `background`. Its generic prompt asks the child to follow the assignment and project instructions and report checks and blockers. It runs a long command as a `background` job; jobs still running when the assignment ends are stopped. A user or project profile named `default` replaces it. No home-directory setup is needed.

Optional profiles are Markdown files with frontmatter:

```markdown
---
name: reviewer
description: Review a proposed change
tools: [read, grep, find, ls]
model: provider/model-id
---

Review the assignment. Report concrete findings and remaining uncertainty.
```

`tools` also accepts a comma-separated string. If supplied, it must be a nonempty list of valid tool names or patterns; malformed restrictions fail when that profile is requested. Omitting it leaves Pi's configured tool defaults in effect. Explicit lists exclude unlisted MCP tools too. To allow MCP tools, name their `mcp__…` entries explicitly. These restrictions control Pi's tool loadout, not operating-system access.

Profiles are discovered once per call:

| `agentScope` | Sources, in override order |
| --- | --- |
| `user` (default) | Bundled `default`, then `<agent-dir>/agents/*.md` |
| `project` | Bundled `default`, then the nearest parent-project `.pi/agents/*.md` |
| `both` | Bundled `default`, then user, then project profiles |

`<agent-dir>` follows Pi's configured agent directory (`PI_CODING_AGENT_DIR`, normally `~/.pi/agent`). Project scope requires the parent context's established project trust, including in headless mode. Review the project and establish trust with `/trust` first. Pi auto-trusts a folder containing only `.pi/agents` because it does not recognize that directory as a protected resource. In that case this extension additionally requires a saved positive trust decision; implicit startup trust is insufficient. Host-gated resources are checked at session startup, so creating a settings file during a turn cannot manufacture approval. There is no model-controlled confirmation bypass or interactive child prompt. Duplicate names within one source and malformed requested profiles fail with their file path.

Children retain normal Pi discovery in their execution directory. A different task cwd has its own project-trust decision; this package never adds `--approve`. Credentials and storage/configuration variables survive, while inherited parent session/model metadata is cleared.

### Subagent results and limits

Each child is an installed Pi CLI process in RPC mode with `--no-session`, driven by the harness protocol below. The extension resolves the host package's declared Pi executable entry; it never relaunches an arbitrary SDK application's entry script. No child session is persisted, parent transcript copied, or transient parent system prompt inherited. The profile prompt is appended to Pi's normal prompt. The runner first sends `get_state`: Pi reads its input only after the startup handlers of its extensions, so a dialog that arrives before the answer cannot be answered and fails the child. An extension that hangs at startup without a dialog keeps the child waiting until its call is aborted or its job stopped. The assignment is one RPC prompt inside a fixed `Task:` envelope and footer, preserving its bytes, including trailing whitespace, without interpreting a leading slash command or shell syntax. A steer message has its own fixed envelope.

A result reports `agent`, `agentSource`, resolved `cwd`, available `model` and `thinking`, `status` (`succeeded`, `failed`, `cancelled`, `running` for a background start, or `paused`), the `id` of a background or paused job, available `exitCode`/`signal`, `output`, `truncated`, bounded `error`, and the total `usage`. The same data is available as `structuredContent` and tool details. A failure or cancellation marks the tool result as an error. The answer is the latest nonblank assistant text; usage sums every run. A run whose final assistant message is blank still fails, with that answer. A call whose resolved `agent`, `cwd`, `model` and `thinking` exceed 8 KiB is refused before launch.

When a child ends, whatever its status and mode, the extension records its usage once, on a best-effort basis, with `pi.appendUsage()`: one `subagent` record per provider and model, with the profile name as note. Pi's footer, session stats and `/session` breakdown count these records, including the usage of nested subagents. The tool result carries no `usage` field.

Success requires an accepted prompt, an authoritative successful final assistant response, non-aborted `agent_settled`, and exit zero. A prompt that Pi refuses fails the child with Pi's error. `agent_end`, partial text, or a zero exit alone is insufficient. A later successful response can recover a provider error; malformed protocol stays fatal. A model length-limit stop is a failure, independently of display truncation.

Model-facing content stays under 50 KiB: at most 40 KiB of answer text and 8 KiB of diagnostics. Per-child parsing retains at most 48 KiB of final answer text and rejects protocol records above 1 MiB. Finalized usage identities are bounded. Truncation is marked; omitted text has no hidden full-output artifact. For larger deliverables, ask the child to write an explicit project file and return its path. The TUI removes terminal controls from task previews and results.

## `background`

### Actions

Examples below are arguments to the `background` tool. `start` launches shell jobs; the other actions accept the handle of a shell job or of a subagent job.

Start a build:

```json
{ "action": "start", "command": "npm run build", "cwd": "./app", "label": "build" }
```

Start a test run:

```json
{ "action": "start", "command": "npm test", "label": "tests" }
```

The default cwd is the active Pi cwd. Relative paths resolve against it. The tool uses Pi's public `getShellConfig()` and honors `shellPath`; it passes the command literally as the final shell argument. It does not apply `shellCommandPrefix`. Shell quoting and expansion remain the caller's responsibility. Ordinary environment variables and credentials are inherited. The five `PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL`, and `PI_REASONING_LEVEL` values are derived from the current launch context; absent values remove inherited metadata. The process markers identify Pi as the parent, including in SDK hosts.

Stdin is closed. There is no interactive input interface or default execution timeout. An unknown command reported by a successfully started shell is a failed job; failure to spawn the shell is a tool error.

| Action | Fields | Result |
| --- | --- | --- |
| `start` | Required nonblank `command`; optional `cwd`, `label`, `unref` | `{ action, job }` after spawn acknowledgement. An instant exit may already be terminal. |
| `list` | None | `{ action, jobs }` with metadata only. |
| `status` | `id` | `{ action, job }`; a failed job is a successful status query. |
| `output` | `id`; optional integer `maxBytes` | `{ action, job, output, returnedBytes, outputBytes, retainedBytes, truncated }`. For a subagent job, `output` is its latest answer, at most 40 KiB, followed by its error once it has ended; `maxBytes` does not apply, and the three byte counts are the size of the returned text. |
| `stop` | `id` | `{ action, job }` after owned process cleanup, with status `cancelled`. Repeated calls share cleanup; terminal calls return existing state. |
| `clear` | `id` of a terminal or paused job | `{ action, id, cleared: true }`. Stops a paused child first, then releases that record and its output. |
| `wait` | Optional `ids` (1–32 handles), `any`, integer `timeoutSeconds` (1–86,400) | `{ action, jobs, running, timedOut }` once every awaited job ended, or the first with `any`. Without `ids`, awaits every running job except `unref` shell jobs, including one being stopped and launches not yet acknowledged, and also returns the jobs that ended during the current run before their notice was sent. A paused job counts as ended. |
| `continue` | `id` of a paused subagent job; optional integer `turns` (1–100) | `{ action, job }` with status `running`. |
| `steer` | `id` of a running or paused subagent job; nonblank `message` (at most 64 KiB) | `{ action, job }` once Pi has accepted the message. A paused job resumes with status `running`, unless its turn has already paused it again. |

Unknown fields and fields belonging to another action are refused. Handles are UUIDs, never arbitrary PIDs. Unknown, cleared, retired, and foreign handles are errors.

For example, read output and stop a still-running job:

```json
{ "action": "output", "id": "c710e799-2adf-4e40-a514-51a26bdd3631", "maxBytes": 16384 }
```

```json
{ "action": "stop", "id": "c710e799-2adf-4e40-a514-51a26bdd3631" }
```

Start a dev server that a `wait` without `ids` skips; naming it in `ids` still waits for it. Its notice and its cleanup are unchanged:

```json
{ "action": "start", "command": "npm run dev", "label": "dev server", "unref": true }
```

Wait up to ten minutes for one job:

```json
{ "action": "wait", "ids": ["c710e799-2adf-4e40-a514-51a26bdd3631"], "timeoutSeconds": 600 }
```

A `wait` result lists in `jobs` the awaited jobs that ended, and in `running` every other running job. A job whose cleanup failed counts as ended: it appears in `jobs` with status `running` and its error. `timedOut` is `true` only when the timeout ended the wait. Interrupting the call rejects it and leaves the jobs running.

### Background results and bounds

Every successful result has matching textual JSON, `structuredContent`, and bounded `details`, with a declared `outputSchema`. The TUI displays results and completion notices as one readable line per job, with the first eight characters of its handle; the expanded view shows the full handle. Terminal controls are removed from the display. The footer shows the number of running jobs of both kinds, under the status key `jobs`.

A `job` has `id`, `kind` (`shell` or `subagent`), absolute `cwd`, optional `label`, `status`, ISO `startedAt`, optional ISO `finishedAt`, available `exitCode`/`signal`, and optional bounded `error`. A shell job adds `command`, `unref: true` when set, and `outputBytes`, `retainedBytes`, `truncated`. A subagent job adds `agent` and `model`; its label is the first line of its task. Status is `running`, `paused` (subagent jobs only), `succeeded`, `failed`, or `cancelled`. Commands, agents and models above 256 bytes, labels above 128 bytes, and cwd above 512 bytes use explicitly marked `…[preview]` metadata. Complete strings are not hidden in details. Error diagnostics are bounded to 512 bytes plus their marker/prefix.

- Maximum **eight live shell jobs**, including startup reservations and incomplete cleanup, and four live subagent children.
- Maximum **32 retained records** of both kinds. Capacity is reserved before asynchronous startup. Clear terminal records explicitly; no record is automatically evicted.
- Input limits: command **64 KiB**, cwd **4,096 bytes**, label **256 bytes**. Supplied strings must be nonblank and NUL-free.
- Output storage: **1 MiB per job**, shared between stdout and stderr, including oversized chunks.
- Output reads: newest **16 KiB** by default; `maxBytes` accepts **1–51,200**. Terminal controls are removed before display. `returnedBytes` counts the sanitized text.
- `outputBytes` counts observed raw bytes. `retainedBytes` counts stored decoded UTF-8 bytes. `truncated` reports discarded output, including a shortened read. Incomplete UTF-8 sequences are held independently per stream until decodable. Display tails begin on a UTF-8 boundary.

Combined output follows observed decoded arrival order. Stdout and stderr do not supply a shared chronological order. Status/list omit logs. Output is ephemeral, with no persistent log directory or full-output-path promise. Redirect output explicitly when a durable artifact is needed:

```json
{ "action": "start", "command": "npm test > test-results.log 2>&1", "label": "durable test output" }
```

### Completion and ownership

In a persistent session, end the parent turn after acknowledging a launch, instead of polling, and rely on the completion notice. Use `wait` when the result is needed within the turn. On natural success or failure while Pi is idle, the extension makes one native `sendMessage` attempt with `triggerTurn: true`. It is not a receipt that a model consumed the notice. A job that ends during a run keeps its notice locally. When the run settles, the held notices go out as one message that requests one turn. A run lasts until this extension's settlement handler, even though Pi reports idle earlier. An interrupted run holds them until the next turn, which a user prompt or a later completion starts.

A job reported by `wait` sends no notice, so a `wait` without `ids` collects a short job that ended before the call at no extra turn. While a `wait` awaits a job, its notice is held; when the last such wait ends without reporting the job, the notice follows the ordinary path. A notice submitted before the wait is not retracted.

A completion notice contains bounded untrusted metadata: handle, kind, originating session/runtime/generation, label, cwd, and terminal outcome. It omits the full command and logs. **Validate the handle with `status` before acting. Ignore unknown/retired handles and notices from an inactive origin.** Use `output` only when logs are needed.

| Event | Jobs and notices |
| --- | --- |
| Ordinary parent turn ends | Accepted jobs continue. Idle completion requests another turn; a completion during a run is sent when the run settles. |
| Parent interruption after launch acknowledgement | Accepted jobs continue. Notices held by the interrupted run wait for the next turn, started by a user prompt or a later completion. |
| Launch interrupted before acknowledgement | Created work is stopped; an unsuccessful launch produces no completion turn. |
| Explicit `stop` | Cancellation intent precedes signals; successful cleanup reports `cancelled` without a new completion turn. |
| Manual standalone compaction | Jobs continue. Completions are held locally and may wait for a later ordinary user turn, even after compaction ends. |
| Automatic compaction inside a run | Completions are held until the run settles, like any completion during a run. |
| Tree picker opened/cancelled without navigation | No job cancellation. |
| Navigation begins | New notice submissions are suspended; jobs continue during summary generation. |
| Navigation succeeds at another point | Old branch jobs are stopped; old handles and unsent notices are retired. |
| Navigation fails or is cancelled after its pre-event | Jobs remain owned. Held notices can wait for a later ordinary user turn. Pi has no public navigation-end event for these outcomes. |
| Quit, new, resume, fork, or reload | Owner is invalidated, unsent notices discarded, and jobs stopped concurrently. No reconstruction or adoption occurs. |
| Explicit `clear` | Removes only a terminal record and its unsent local notice. |

A later ordinary user turn can receive retained local notices as context without requesting another turn. The batch is bounded to 24 KiB. There is no polling, retry timer, acknowledgement protocol, persistence, or autonomous replay guarantee. A second completion after that recovery turn regains ordinary native handoff.

**Pi owns an already-submitted notice.** The extension submits notices only while Pi is idle, and Pi starts their turn at once. The extension cannot withdraw a submitted notice: `stop`, `clear`, and teardown do not retract it. The extension never rewrites Pi's queues.

Lifecycle handlers run sequentially across extensions. A completion while an earlier asynchronous shutdown handler is held can still be submitted by this extension's active owner. Once this extension's shutdown handler invalidates that owner, late callbacks submit nothing. Submitted notices retain the origin described above.

A one-shot Pi process is not a persistent assistant. It collects its jobs with `wait` before exiting; jobs still running at exit are cleaned up.

## Harness protocol

A harness is a wrapper that runs Pi in `--mode rpc` with this extension, sends the task as a `prompt`, and keeps Pi alive while jobs hold the run. The subagent runner is one. This section is for authors of other wrappers.

The harness sets `PI_JOBS_HARNESS=1` in Pi's environment. The extension removes it from the environment of shell jobs and sets it for every subagent child. Under the variable, the extension changes two things:

- It never starts a turn. Notices stay held until the next prompt, which carries them.
- Its status under the key `jobs` is a JSON record, such as `{"running":2,"ended":1}`. It reaches the harness as an `extension_ui_request` with `method: "setStatus"` at every change, zero included, and is cleared at retirement.

`running` counts the jobs with a handle that run, except `unref` shell jobs and jobs whose cleanup failed. `ended` counts the jobs with a handle, except `unref` ones, whose outcome the model has not received: a held completion or pause notice. A job reported by `wait` or carried by a prompt leaves `ended`.

`src/harness-loop.ts` holds the decision rule, without imports. Feed it every stdout record of Pi; it returns what to do next:

- `reply` — answer a dialog request with the given cancelling record. Nobody can answer a dialog in a harness. Pi reads its input only after its extensions' startup handlers, so a harness first sends a command that Pi answers at once, such as `get_state`: a dialog before that answer cannot be answered, and the harness stops Pi.
- `wake` — send a wake prompt. `last` marks the final allowed wake turn.
- `pause` — the cap is reached while notices are held. `grant(turns)` resumes the loop; a run started meanwhile, by a steer, also ends the pause.
- `finish` — close stdin; Pi shuts down in order and stops its jobs. `capped` reports work still held after the final wake turn.

The loop decides once a run has settled (`agent_settled`) and no run is open (`agent_start`). It waits while `running` is above zero, wakes while `ended` is above zero, and finishes otherwise. A cleared status, or a text that is not the record, counts as zero, so a Pi without this extension behaves as one-shot Pi. The loop takes no decision between a wake prompt and the settlement of its run: Pi runs the recovery of held notices before it opens the run.

## Process ownership and cleanup

Subagent children and background jobs share Pi's operating-system permissions, filesystem, credentials, and network. This is not a sandbox. Keep work attached: do not use `nohup`, daemonization, or detachment to outlive the owner. There is no external-PID adoption. Subagents have no persistent session, resume, inter-agent messaging, or automatic worktree.

One registry per session owns the shell jobs and the subagent children, foreground ones included. A foreground call's abort stops its child; `stop` cancels a background child. Session shutdown/replacement, reload, and successful tree navigation retire the old registry and stop everything it owns. Opening or cancelling a tree picker does not itself cancel work. Late launch preparation and callbacks cannot become work for a replacement owner. Teardown also awaits live subagent runs, including pending launch preparation and prompt-file cleanup.

Managed launches use an owned Unix process group without `unref()`. Cancellation starts immediately with TERM. Cleanup takes process-table snapshots (from `/proc` on Linux, `ps` on macOS), retains discovered descendant identities/groups across leader exit, refreshes descendants at escalation, and force-kills survivors after a shared five-second graceful deadline, allowing cooperative nested tools to clean up first. Direct-child exit and drained pipes are awaited separately with bounded failure reporting. Linux checks `/proc` start times before later signals; macOS snapshots compare `ps` start times and remain untested here. Zombies are terminal, and the direct child is reaped. Pi's own signal handling can force-kill its tracked bash groups during grace, so a subagent's descendants are not each promised five seconds. Independent jobs stop concurrently; another extension's handler can be awaited separately by Pi.

Process-query failures and unconfirmed survivors are cleanup errors. A job whose cleanup failed stays `running` with an explicit error, occupying live capacity and refusing `clear`; a later explicit `stop` can retry. A launch whose cancellation cleanup fails reports its retained handle as an error. Unresolved ownership remains in the active extension runtime for a fresh cleanup attempt. While a lifecycle cleanup is in progress or incomplete, new launches are refused. Natural shell exit also cleans remaining owned work before finalization, preserving the shell's actual exit outcome.

These guarantees cover ordinary attached work observable at cleanup boundaries and retained process groups; they do not provide crash recovery or supervision of deliberately escaped daemons. Strict cleanup after `kill -9`, host crashes, machine failure, or runtime crashes is outside the guarantee.

## Maintainer checks

From the repository root, using the repository's Node version, complete `npm run build` before integration, including filtered files. Preflight checks provisioning only; rebuild after source changes.

```sh
npm run build
npm test --workspace @alignfirst/pi-jobs
npm run test:integration --workspace @alignfirst/pi-jobs
npm run typecheck --workspace @alignfirst/pi-jobs
npm run lint --workspace @alignfirst/pi-jobs
npm pack --workspace @alignfirst/pi-jobs --dry-run --json
```

`test/process-tree.test.ts` runs the conformance suite of `src/process-tree.ts`: real descendants, TERM resistance, separate groups, retained pipes, actual Pi/bash cleanup, query failure/retry, and reaping. `test/background-lifecycle.test.ts` uses Pi's public session runtime and a local scripted provider to exercise scheduling and replacement. `test/background-tool.test.ts` covers public actions, waits and their notices, startup/cancellation races, capacity, cleanup failures, and output limits. The subagent tests include a deterministic headless Pi parent issuing two sibling subagent calls, the shared limit of four children, background children and their handles, saved-trust/refusal cases, actual SDK reload, and an actual Pi parent shutdown with nested Pi/bash work. `test/harness-loop.test.ts` covers the harness loop. `test/harness-host.test.ts` runs actual Pi in RPC mode under `PI_JOBS_HARNESS`, and an actual parent whose child takes a wake turn. Deterministic tests require no external model or network request. `test/integration/assistant-integration.test.ts` runs through `test:integration` and adds real CLI subprocess tests through the packed extension; this is a test dependency only. Repository `npm run release:smoke` verifies a standalone packed install without either CLI. Opt-in live and real terminal lifecycle checks, including a headless parent delegating single and sibling assignments, are documented in [Pi Extensions](../../docs/pi-extensions.md#checks).

MIT. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
