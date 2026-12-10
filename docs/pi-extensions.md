---
title: Pi Extensions
summary: The independent subagent and background packages, their ownership boundary, and regression checks.
read_when:
  - changing Pi subagent dispatch, background jobs, cleanup or completion notices
  - integrating a persistent Pi assistant or a headless Pi coding child
  - testing or packaging the Pi extensions
---

# Pi Extensions

Two independently installable MIT packages extend Pi without requiring AlignFirst, git or each other:

| Package | Source | Responsibility |
| --- | --- | --- |
| [`@alignfirst/pi-subagent`](../packages/pi-subagent/README.md) | `packages/pi-subagent/src/` | Synchronous isolated Pi children through `subagent`, one task per call, with a bundled worker and optional profiles. |
| [`@alignfirst/pi-background`](../packages/pi-background/README.md) | `packages/pi-background/src/` | Arbitrary attached shell commands through `background`, prompt startup acknowledgement, bounded output, status/cancellation, `wait`, a job status line, a readable display and native completion turns. |

Each package declares only root `index.js` in `pi.extensions`. That published file forwards the default factory from compiled `dist/index.js`, keeping Pi's compact npm-source labels free of `:dist`. Imported Pi libraries and TypeBox are host peers, not bundled runtime copies. Public schemas, output bounds, examples and provenance are maintained in the linked READMEs. `packages/pi-subagent/src/run.ts` defines its parameters/results; `packages/pi-background/src/background-tool.ts` defines its action union/results. Neither package installs profiles or skills. Disable an existing local `subagent` implementation explicitly before loading its packaged replacement; keep user profiles.

## Integration boundary

[The AlignFirst Assistant](assistant-architecture.md) chooses the child adapter, protocols, prompt, worktree and durable run identity. A persistent Pi assistant launches ordinary `alignfirst code new/resume ... --quiet --meta <unique-run-key>` through `background`. The assistant retains the original worktree, generic handle, unique key, exact resolved run-file path and child conversation ID separately. On a completion notice it checks handle ownership, then retrieves `code status <exact-file> --result`, resolving by the unique meta key only when the path is not yet known. The CLI owns companion resolution and reconciliation. Result-only output excludes the transcript but has no numeric final-text cap.

The assistant's harness and the agent's harness are independent. The assistant never replaces `alignfirst code` with a direct `subagent` call. A Pi coding child can use synchronous subagents, including in headless operation, with normal provider configuration and saved project trust. Installing the `alassistant` skill supplies instructions only. See `npx -y alignfirst setup guide coding-agent-assistant`.

## Runtime ownership and cleanup

Loading only registers capabilities. Work belongs to the active runtime, session and tree branch. Retirement invalidates authority before asynchronous cleanup; late callbacks cannot submit new notices for the replacement owner. An ordinary parent turn ending leaves accepted background jobs running. A `subagent` call waits for its child, and interruption cancels that child. Parallel subagents are sibling calls in one message; they share a limit of four live children per session, and further calls queue. An interrupted `wait` leaves its jobs running. Interrupted startup cancels unacknowledged background work.

Shutdown, session replacement, reload and successful navigation to a different tree point stop owned work. Merely opening or cancelling the tree picker does not stop it. Commands must stay attached; no daemonization or detachment is supported. Cleanup sends TERM immediately, escalates after a shared five-second graceful window, and awaits bounded direct-child reaping and pipe draining. Jobs stop concurrently. Incomplete cleanup remains an explicit error with retained ownership for retry, not a successful cancellation. Until the retry succeeds, both packages refuse new launches. Crash/SIGKILL recovery and deliberately escaped daemons are outside the guarantee.

Each package has its own small `process-tree.ts` leaf so installation stays independent. Apply generic fixes to both copies; pi-background's `test/process-tree.test.ts` runs one conformance suite against both. They supervise observable attached descendants and retained process groups, including Pi's separately grouped bash work. On Linux they read the process table from `/proc` and skip processes being reaped or unreadable, as `ps` does; `ps` serves macOS only. This is process ownership, not an OS sandbox.

## Notices are not workflow completion

Natural background completion attempts one small native `sendMessage` with `triggerTurn: true`, only while Pi is idle. A job that ends during a run keeps its notice locally until this extension's `agent_settled` handler, which sends the held notices as one message. Pi reports idle before settlement handlers run, so the extension tracks the run itself from `agent_start`. An aborted run holds its notices until the next turn, which a user prompt or a later completion starts. The notice carries origin and handle metadata, not full commands, delegated prompts or logs. It is a wake hint, not an acknowledgement that the model consumed it. Validate the handle with `background` status before taking workflow action; unknown/retired handles or inactive origins authorize none. While a `wait` awaits a job, its notice is held. A job that `wait` reports as ended sends no notice. Without `ids`, `wait` also returns the jobs whose notice is still held, so a run collects short jobs at no extra turn. It reserves launches not yet acknowledged, and one timeout covers acknowledgement and completion.

During standalone manual compaction and navigation, unsafe handoffs remain **local pending notices**. Failed/cancelled navigation has no public terminal event, so held notices can wait for a later ordinary turn, even after navigation or compaction has ended. That turn receives retained notices as context without another requested turn. Teardown discards local notices; there is no replay after reload.

Once submitted, a message is **Pi-owned** and starts its turn at once. The extension cannot retract it and never rewrites native queues. There is no exactly-once delivery, retry timer or autonomous continuation guarantee. A one-shot print/JSON Pi process exits rather than remaining available for background reporting. Such a run collects its jobs with `wait` before it ends.

## Supported and tested baseline

Both packages require **Node.js 22.19.0 or later** and **Pi 1.8.0 or later**. Ordinary unit suites, the `pi-background` integration suite, the packed release smoke and the live acceptance with Terra pass on **Linux / Node 26.13.1 / Pi 1.9.0**. The CLI-runtime suites were excluded from this upgrade. Earlier Pi 1.3.0 deterministic package/host tests ran on **Linux**, **Node 26.8.1**, **Node 24.22.0** and **Node 22.23.3**, with local scripted providers. The exact Node 22.19.0 floor has not been exercised. macOS and Windows through WSL are supported targets awaiting platform acceptance; native Windows is refused before launch. Host peer ranges of `*` follow Pi packaging rules; they neither enforce the Pi 1.8.0 minimum nor certify future versions.

The historical deterministic matrices cover public tools, bounded results, ownership races, real descendants, headless subagents, native idle/busy delivery and lifecycle replacement. Earlier release smoke installed each packed extension independently and together against Pi 1.3.0. Cross-product tests launch the real AlignFirst CLI through a packed background extension, with controlled child streams and companion-backed worktrees.

Historical live acceptance with Terra exercised headless single/parallel delegation, idle and busy completion without further human input, quiet AlignDev Pi children, exact result retrieval and dependent verification, out-of-order worktrees, question relay, authentication failure and explicit cancellation without coding retry. Real terminal quit and `/reload` checks verify cleanup after a model-launched job. These observations establish the tested workflow, not general model obedience. Pi work does not certify or migrate the outstanding Claude/Codex/OpenClaw completion paths.

## Archived headless feasibility research

B7's five native Pi 1.3.0 settlement characterization checks used a test-only SDK extension, not the shipped background extension. Their exact reproducers from commit `66c87aa`, prerequisites and manual reproduction notes are preserved with the ticket evidence in `.plans/side-25/b7-native-settlement-reproducers/` in the separate work-files repository. They are outside active package tests and published artifacts.

B7 remains blocked and unshipped; production waiting is unchanged. Removing these checks removes no shipped extension behavior coverage, but loses automatic upstream-change detection. Revisiting B7 requires a deliberate fresh feasibility gate, including cancellation and cleanup-failure safety, rather than relying on historical assertions that upstream bugs persist.

## Checks

From the repository root:

```sh
npm run build
npm test --workspace @alignfirst/pi-subagent
npm test --workspace @alignfirst/pi-background
npm run test:integration --workspace @alignfirst/pi-background
npm run typecheck --workspace @alignfirst/pi-subagent
npm run typecheck --workspace @alignfirst/pi-background
npm run lint --workspace @alignfirst/pi-subagent
npm run lint --workspace @alignfirst/pi-background
```

`packages/pi-background/test/integration/assistant-integration.test.ts` runs through `test:integration` and packs the prebuilt background extension. Complete the root `npm run build` first, including for filtered files. Integration preflight checks provisioning only; rebuild after source changes. It exercises exact companion files and quiet results for out-of-order worktrees, and a stop that reaps a TERM-resistant coding child. Fixture-local executables reject accidental npx/registry fallback.

After builds, run the packed-distribution gate:

```sh
npm run release:smoke
```

It installs the CLI tarballs without Pi, then installs each extension alone in a disposable Pi install at the test driver's pinned version and checks that it bundles no host or sibling copy. `scripts/pi-packed-smoke.mjs` loads the extension through Pi's public resource loader and runtime, with a network-rejecting scripted provider. It checks for load errors, side effects and one tool per extension, then makes one subagent call, or one background start followed by a `wait`. The drivers make no external model requests; only npm installation needs registry access.

Live tests stay outside `npm test`, CI and release smoke. Opt in explicitly after builds:

```sh
node scripts/pi-live-acceptance.mjs --run
```

The runner packs and installs disposable artifacts, resolves the required `PI_ACCEPTANCE_MODEL` selector from Pi's catalog and checks existing authentication. The selector comes from the environment or, failing that, from the git-ignored `scripts/.env`. A missing selector, an unavailable model or a missing credential fails the command. The disposable Pi home links `auth.json` to the user's real file, so a token refresh during the run updates the user's login under Pi's lock; a copy would refresh on its own and invalidate that login. The runner strips the variables of the harness that launched it, such as `CLAUDECODE`, and removes the isolated installation in `finally`. Sanitized evidence is retained in the printed directory. The terminal lifecycle probe requires Linux and Python 3. The `subagents` group makes one call, then two concurrent calls, both directly and from a headless parent that issues the two calls in one message. To repeat one group, set `PI_ACCEPTANCE_CASE` to `subagents`, `ordinaryCompletion`, `assistant`, `failureCancellation` or `cliLifecycle`.

Use disposable HOME and Pi settings/session directories and explicitly loaded extensions. Do not modify installed extensions, global trust/settings or expose credentials to test discovery. For a manual check, link `auth.json` the same way; never copy it. Follow [Releasing](releasing.md#adding-a-package-name) for the owner's new-name bootstrap and trusted-publisher prerequisites; documentation does not authorize publication.
