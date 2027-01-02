# alignfirst

## 0.38.3

### Patch Changes

- 37ef1a9: Pointed the README and the package homepage to the home page of the website, and added the profile to the `dispatcher run` command of the README.

## 0.38.2

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.
- Updated dependencies [3c75f54]
  - @alignfirst/docmap@0.16.1
  - @alignfirst/workspace@0.45.2

## 0.38.1

### Patch Changes

- 476a1a9: Fixed `companion register`, `companion unregister` and `workspace setup`, which ran Git while holding a registry lock.
- 49f2c9d: A watch judge now says why it failed when a Pi extension opens a dialog at startup.
- e68437e: The dispatcher now marks a settled answer with ✅ instead of 👌, and keeps 👍 where the platform has no ✅.
- Updated dependencies [476a1a9]
  - @alignfirst/workspace@0.45.1

## 0.38.0

### Minor Changes

- 0a38969: Added the variable `ALIGNFIRST_HOME`: an absolute path that replaces `~/.alignfirst` for the settings, the global assistant instructions, the assistant store, the watches, the state of the dispatchers and the companions. The sessions that the CLI launches receive it. The installed releases stay in `~/.alignfirst/install`, whatever the variable. `alignfirst doctor` and `alignfirst dispatcher status` print the directory in use.
- 548ba69: A dispatcher now follows the comments of a ticket from its claim: it adds the 👀 and sends a comment posted during a run to the running assistant as a message. `alignfirst dispatcher status` shows the messages that an assistant left unread, and the dispatcher resumes it to read them. `alignfirst message send --ticket`, from a dispatcher, reaches only an assistant that this dispatcher started. The assistant store has a new format, which an earlier release on the same machine cannot use: after the update, a background one included, restart the running dispatchers, which otherwise fail at their next turn. In a project that pins an earlier release, and after a return to one, the commands that use the store fail, `dispatcher` and `feedback` among them.
- 959284a: Breaking: removed the `dispatcher.signature` setting of `alignfirst.json`. A configuration that still holds it is rejected: delete the property. A dispatcher now ends its comments with `— Dispatcher`, unless the new `dispatcher.ownAccount` tells that its account is its own. Added `tracker.statuses.spec`, where a ticket waits until its implementation is decided, and `tracker.assignees`, which names who gets a ticket moved to a status. A dispatcher now asks each question in a thread, resumes an assistant once every question has its answer, and resolves the thread of a settled question. Every assistant adds 👀 to a comment that it will act on. `alignfirst assistant guide dispatcher` no longer prints the playbook, which `alignfirst assistant guide playbook` prints.
- 83c3f8e: Breaking: the `dispatcher.review` section of `alignfirst.json` replaced the `autoMerge` and `orangeFlags` settings. A configuration that still holds one is rejected: delete the property. `review.when` tells which finished PR/MRs need a review: `"always"`, the default, or a list of criteria, which replaces the built-in ones. A dispatcher now merges a PR/MR in review once it is approved: `review.approvals` gives the number of approvals, and the rules of the platform without it. A team that merges by itself says so in `dispatcher.instructions`.
- 2db369e: Added messages between sessions: with `alignfirst message`, dispatchers, assistants and coding agents send each other messages and discuss, and a watch follows a message or a discussion. `alignfirst assistant awareness` prints the quota warnings and the new messages of an assistant. The root setting `awareness` enables these checks and replaces `code.quotaCheck`. An assistant started by `alignfirst assistant new` or by a dispatcher, and its coding agents, run them whatever the setting. A coding agent on Pi is now woken at each ended job, without a cap of wake turns. The assistant store has a new format, which an earlier release on the same machine cannot use: after the update, a background one included, restart the running dispatchers, which otherwise fail at their next turn. The `dispatcher` and `feedback` commands also fail in a project that pins an earlier release, and after a return to one. A coding agent started by an earlier release gets a new address when it is resumed: reach its former watches with `--owner <harness>:<session id>`.
- 7ac544d: Added the ticket handover: an interactive coding-agent session, outside Codex, hands a ticket over to a non-interactive assistant that it starts for the ticket, relays its questions and watches its PR/MR. The new setting `ticketHandover` of `~/.alignfirst/settings.json` defaults to `"auto"`: the session hands tickets over by itself from its second ticket. Set it to `"manual"` for a handover on request only. The procedure is in `alignfirst assistant guide ticket-handover`.

### Patch Changes

- dc76115: Fixed `alignfirst watch add gitlab mr` on a merge request whose pipeline runs in a fork. The `checks` events count the pipeline as one check when the account may not read the jobs of the fork, or when the pipeline failed without any job, in a fork or not. A skipped or manual pipeline whose jobs are not readable counts no check.
- d9db451: Fixed three passages of the assistant guides. On a project without a remote, the change wrap-up no longer asks for a push and a pull request: the assistant reports the finished branch and leaves its merge to the user. In the onboarding procedure, the clone now reads as applying only to a repository given as a URL, and the companion route names what authorizes its work-files setup: the user's statement that the repository must stay untouched.
- 42b7a87: Fixed the onboarding procedure of the assistant for a repository without a remote. The approval message and the preparation steps no longer describe a setup branch and a pull request for it: the agent commits on the default branch, which the approval message names, and the original request resumes in the same turn.
- ff8f175: Fixed a dispatcher that could resume an assistant again and again for messages it cannot read: `alignfirst dispatcher status` now tells apart the unread messages that already waited when the last run started, and the dispatcher no longer resumes for those. Every message that resumes an assistant now asks it to check its messages. In a sandbox that forbids writing the assistant store, `alignfirst message check` and `alignfirst assistant awareness` now tell the session to run the command outside the sandbox when its harness allows it. Any other failure of the store no longer tells it to stop checking.

## 0.37.0

### Minor Changes

- 3fb0c7f: Breaking: removed the `deciders` setting of the `dispatcher` section in `alignfirst.json`. A configuration that still holds it is rejected: delete the property. A dispatcher takes an answer, a review or a request to merge from the user, whom it recognizes from the context. `alignfirst setup guide assistant-project` now says who can influence the work of an assistant, and what protects it.

### Patch Changes

- 06c4699: Changed how a dispatcher writes its own questions. Each comment that waits for the user's answer, a failure included, is a block `❓ D1 - {title}: … ➡️ {the recommendation}`, as the assistants write theirs. The blocks are numbered within the ticket that holds them, and written in the language of the ticket.
- 0bc2e4b: A non-interactive assistant now asks the user what an interactive one asks: it no longer decides a product question by itself. Under a dispatcher, tickets wait for an answer more often.
- 355c960: Ticket comments now reach the assistant. An assistant reads its ticket again before it creates the PR/MR, and a dispatcher resumes an assistant when the user commented on the ticket during its run. A dispatcher also leaves a ticket that was closed or canceled during the run. Both say so and ask when a request looks wrong. `dispatcher status` gives the number and the queue time of the last run of each ticket.

## 0.36.0

### Minor Changes

- 3b463b9: `alignfirst code quota` now prints every enabled profile that has a quota source, whatever profile the project selects, or the one that `--profile` names. It remembers a reading or its failure for 15 minutes, for the native directory it was read under, and `--refresh` reads again. With `code.quotaCheck: true` in `~/.alignfirst/settings.json`, the delegation guide tells the assistant to read the quotas before each protocol run. The assistant store has a new format: an earlier release on the same machine, such as one that a project pins, no longer reads its remembered model lists and looks them up at each launch.
- 3b463b9: Breaking: replace `alignfirst install --with-skills`, now removed, with `alignfirst install --with-command-skills`. The command skills are one set of ten: the nine protocol skills and `alassistant`. The `aldispatcher` skill is gone, and the next update of the skills removes it: use `alignfirst dispatcher run`. `alignfirst doctor` now reports a missing `alassistant` beside the other command skills, accepts `alassistant` installed alone, and compares the version of each skill with the one that the release ships. `skills update` and `install` no longer ask for more skills when `alassistant` is installed alone.
- 97a6108: Made `alignfirst dispatcher run` retry a failed turn after 1, 5 and 15 minutes, and wait out a usage limit for up to 35 days: it probes the refused profile and model, then restarts the dispatcher and its assistants by itself. Added a log of each dispatcher session, shown by `alignfirst dispatcher logs`. The assistant store has a new format, which an earlier release on the same machine cannot use.
- 3b463b9: Breaking: start a dispatcher with `alignfirst dispatcher run`, in the project that configures it. It replaces `assistant new --dispatcher` and the interactive dispatcher, which are removed. In a terminal, outside any coding agent, it needs `--profile`. Move the dispatcher's policies from that project's `ASSISTANTS.md` to the `dispatcher` section of `alignfirst.json`; `alignfirst setup guide assistant-project` lists its properties, none of which is required. Remove `dispatcher.specRequest` and `dispatcher.specReady`, now ignored with a warning: the dispatcher requests no spec, and each assistant decides how to carry its ticket. `dispatcher run` supervises the dispatcher in the foreground, continues an interrupted one, starts a fresh session above `maxContextTokens` or after a compaction, and prints the final report. `dispatcher stop`, `status`, `send` and `stats` stop it, show its state, give it a message and print its statistics. In a dispatcher session, `assistant new` and `assistant resume` queue the run with its `--profile`, `--model`, `--effort` and `--meta`. These commands need Node.js 22.13 or later, or Bun.
- 3b463b9: Documents under a record directory, `decisions` or `reports` by default, no longer get a score: `docmap --report` lists them as records, and `docmap --check --base <ref>` skips them. The other errors of `--check` still apply to them. `--record-dir <dir>`, repeatable, replaces the default directories, and so does `docmap.recordDirs` in `alignfirst.json` under `alignfirst docmap`.
- 3b463b9: Added `alignfirst feedback`: the assistants record what surprised them in AlignFirst, in a project's setup or on the machine, and a new report on a known entry counts instead of repeating it. `feedback list` shows the entries, `feedback mark-escalated` records the issue that carries them, and `feedback dismiss` closes those that will not be fixed. `alignfirst doctor` prints the number of pending entries. `feedback add` requires the project of the report in `--project`, and a dispatcher escalates only the entries first recorded for the project where it starts. These commands need Node.js 22.13 or later, or Bun.
- 3b463b9: To keep sharing `.local` between worktrees, list it in `workspace.sharedDirs`. It then follows the rules of any shared directory: `workspace setup` creates it in the main worktree when it is missing, and refuses it when it is tracked. When it is not listed, setup still links an untracked `.local` of the main worktree, with a warning. This implicit share ends with AlignFirst 1.0.
- 3b463b9: Added global assistant instructions per profile: when `~/.alignfirst/ASSISTANTS.<profile>.md` holds text, it replaces `~/.alignfirst/ASSISTANTS.md` for the assistant sessions of that profile.
- 3b463b9: Added the `tracker` section of `alignfirst.json`: the platform of the tickets, the launcher that replaces its CLI, where the tickets live, and the names of the statuses. `assistant context` prints it to every assistant.
- 3b463b9: A reply in a thread of a Linear issue, or of a GitLab issue or merge request, now yields a `reply` event that names its thread, in place of a `comment` event. After its events, `alignfirst watch next` says how many watches remain.

### Patch Changes

- 7ad9e94: Changed how an assistant addresses its agent in the delegation guide. It keeps its messages short. When it agrees without knowing first-hand, it withholds its approval: it asks what the proper solution would be, or tells the agent to do the proper thing. When it disagrees, it withholds its solution and challenges the agent's choice with a question. Removed the canned reply "All recommendations accepted".
- 3b463b9: `code resume` and `assistant resume` without `--meta` keep the key of the session, so `status --meta` finds the latest run. A Codex run whose access token cannot be refreshed now ends with `exitReason: auth_required` and the login instructions. `ticket --next --new-cycle` fails with a clear message after cycle `Z`. On Linux and macOS, `sync`, `update` and `watch next` take over the lock that a dead process left since this release, even when another process now has its pid. The guides tell an agent to run a guide command alone, and an assistant to send a plain message only to a session whose run has ended. They tell a non-interactive assistant never to wait for a person, and to remove the watch of a PR/MR once its CI has settled.
- Updated dependencies [3b463b9]
- Updated dependencies [3b463b9]
  - @alignfirst/docmap@0.16.0
  - @alignfirst/workspace@0.45.0

## 0.35.0

### Minor Changes

- 51f2eb3: Added the `assistant.newTicket` setting of `alignfirst.json`: `ask`, `tracker` or `side` tells an assistant what to do with work that arrives without a ticket. An assistant no longer creates a ticket or reserves a side ticket on its own initiative.
- e5d2a19: The docmap guide states what a document holds, its shape and how to edit it. `docmap --report` scores each document, and `docmap --check --base <ref>` fails when a document above the score threshold or above 30,000 characters got worse than at the merge base. `--threshold <n>`, or `docmap.scoreThreshold` in `alignfirst.json`, sets the threshold (default: 20). The frontmatter key `skip_size_check: true` exempts a document from the size checks. `docmap --check` now also fails on a dead Markdown link: fix the links it reports, or pass `--skip-link-check` in a CI that runs it. Earlier versions ignore that flag with a warning. To improve an existing documentation, rank its documents with `docmap --report`, then follow `alignfirst setup guide docmap-rewrite-docs`.

### Patch Changes

- 51f2eb3: Routed every code change of the assistant through a `change` runbook, carried out a ticket the assistant is only pointed at, and moved the read of the delegation guide to session start. `alignfirst assistant guide change` replaces the `side-ticket` topic. Reorganised the assistant guides so that each rule is stated once: the working-session guide now routes a request in a single step.
- 924a508: `assistant new --help` and `assistant resume --help` now print their help to an assistant started without `--dispatcher` and under OpenClaw, which refused them. `code quota` labels a Codex window without a duration by its own slot ("Secondary window"), not by its position after an invalid window. The watch judge now warns when it reads the deprecated `aligndev.settings.json`. The `assistant --help` note on `code.fallbackProfile`, the invalid-settings error and the channel starter instructions were corrected.
- e93cf62: Added "Managing the agent" to the delegation guide: an assistant asks its agent more than it tells, meets a proposal it disagrees with by asking a question, and stays ready to change its mind.
- 51f2eb3: An interactive assistant now watches the PR/MR it created and handles what the watch reports as its author: a failing check, a review or a comment. It watched the CI alone before.
- 924a508: `alignfirst doctor` now checks that `@alignfirst/pi-jobs` is installed for each enabled `pi` profile, and warns with the install command when it is missing.
- Updated dependencies [e5d2a19]
- Updated dependencies [924a508]
  - @alignfirst/docmap@0.15.0
  - @alignfirst/workspace@0.44.1

## 0.34.0

### Minor Changes

- 5050a6d: Breaking: in `alignfirst.json`, a `dispatcher` section replaces the `assistant` section. Its `specRequest` and `specReady` are required, and its `maxParallelAssistants` replaces `maxParallelTickets`, without a default: no limit applies unless you set one. `alignfirst assistant new --dispatcher` fails when the main worktree has no such section. A dispatcher now handles tickets of several projects from the repository where it starts, requests a spec before a ticket that needs one, and asks its questions on the ticket board. It takes an answer, a spec path or a review only from a decider: a person its instructions name, else one with write access to the tracker or the repository. With `autoMerge` disabled, it still merges a PR/MR that you ask it to merge. A non-interactive assistant leaves its questions in its report.
- b3dd222: Shortened the setup prompt to "What can I set up?". `alignfirst doctor` and `alignfirst setup status` now group their output by machine and project, and skip the project part outside a Git repository. The status report marks a failed check with `error:` and checks the companion registry on the machine side. An invalid `cliVersion` no longer hides the install state.

## 0.33.0

### Minor Changes

- 3d30630: Added `--skip-signature-check` to `install` and `update`, for a trusted registry that provides no signatures. Shortened the skills report and the messages of `update` under a pin. Bare `alignfirst setup` prints the setup guide, `install` replaces the link of a global npm installation of AlignFirst, and unnamed command watches are numbered.
- 3d30630: Changed the syntax of `alignfirst skills install` and `alignfirst skills remove`: name each skill with `--skill <name>`. Both commands now reject positional names.

### Patch Changes

- 3d30630: Fixed `alignfirst watch add` losing a watch when two calls ran at the same time.
- 3d30630: Simplified the commands that move the skills from `npx skills` to AlignFirst: `npx -y skills remove --global --yes paleo/alignfirst`, then `alignfirst skills install`.

## 0.32.0

### Minor Changes

- 9c8e79a: Added `--commands` and repeatable `--skill` options to `alignfirst skills install`, simplified migration from `npx skills` to two commands, and added a setup prompt after linked installs.

## 0.31.0

### Minor Changes

- 6a48a92: Added Grok Build as a coding agent, assistant harness, quota source and watch judge.
- b10eadd: Added `alignfirst skills install|update|remove`, which manage the AlignFirst skills without `npx skills`: `install --with-skills` adds the default skills, `update` refreshes them, `uninstall` removes them and `doctor` checks them; while `npx skills` tracks them, the CLI leaves them unchanged and prints the commands that hand them over, and `manageSkills: false` in `~/.alignfirst/settings.json` keeps another skill manager.
- 277ff14: Opened the work files to reviewers as a last resort in the review protocol, and added the simplification pass to the assistant's code-review runbook.

### Patch Changes

- 6ae7f73: Restored automatic thread takeover in Slack and Discord on OpenClaw 2026.11.5 and later.

## 0.30.0

### Minor Changes

- 7d6f282: Added `alignfirst watch`, which waits for a change on an issue, an issue list, a PR/MR or the output of a command, optionally judged by a coding agent chosen through `--judge-profile` or the `watch.judge` setting; `alignfirst assistant new|resume|status|tree`, which start and follow non-interactive assistants; the dispatcher, an assistant that hands each ticket to an assistant of its own and tracks them, with its guide `alignfirst assistant guide dispatcher` and `assistant new --dispatcher`; and the `assistant` section of `alignfirst.json`, with the question channel and the dispatcher settings. Renamed the coordinating agent of the review protocol to the review lead.

## 0.29.2

### Patch Changes

- e773937: The OpenClaw setup skill is now named `alignfirst-openclaw-setup`.

## 0.29.1

### Patch Changes

- c344e54: New Claude, Pi and Antigravity coding sessions no longer open with the instruction to wait for background jobs before ending the turn; Codex sessions keep it.

## 0.29.0

### Minor Changes

- 09451b7: `alignfirst code` runs a Pi coding agent in RPC mode: with `@alignfirst/pi-jobs` loaded, the agent keeps running while its background jobs run, for up to ten wake turns. A run that still holds work after the last one succeeds with the exit reason `wake_cap`. The setup guides now install `@alignfirst/pi-jobs`, which replaces `@alignfirst/pi-background` and `@alignfirst/pi-subagent`.

### Patch Changes

- 9a60052: Improved documentation about the Pi subagent extension.
- a4ed09e: With `preferInstalled`, a package-runner call that runs the installed launcher, such as `bunx alignfirst` with the launcher on `PATH`, now prints the bare `alignfirst` commands.
- b6eb041: Ctrl+C on `alignfirst code` now lets the coding agent stop its background jobs before it exits. A second Ctrl+C force-quits; a repeated `SIGTERM` or `SIGHUP` is ignored.
- 3d0c586: `alignfirst code` now waits ten seconds instead of two before force-killing a terminated coding agent, so a Pi agent can stop its background jobs.

## 0.28.1

### Patch Changes

- 9b6086f: Made the setup guide recommend the installed CLI first when the status report shows `install absent`, and keep the package runner for native Windows or a declined installation.
- 9b6086f: Asked the assistant for concise questions to the user that carry their own context, and for plain-text questions when it runs in a coding agent.

## 0.28.0

### Minor Changes

- da866aa: Split `alignfirst setup` into `setup guide` and `setup status`: bare `setup` now fails and names `setup guide`, `setup guide` prints the entry guide, and `setup status` prints the project state. `alignfirst install` now prints the recorded runtime.

## 0.27.0

### Minor Changes

- f120ea7: Added `alignfirst install`, `update` and `uninstall`: the CLI installs its releases in `~/.alignfirst/install/`, runs pinned releases from there, updates itself, runs instead of a package-runner call when `preferInstalled` is set, and offers to add its directory to `PATH` in the shell profile.
- 5ff1c55: Added an optional maximum duration for dev servers, configured per project with `devServer.maxDurationMinutes` in `alignfirst.json` or machine-wide with `devServer.defaultMaxDurationMinutes` in `~/.alignfirst/settings.json`, stopping each run automatically at its deadline as `dev down` would.
- f120ea7: Removed `ALIGNFIRST_ARCHIVE_DAYS` and `ALIGNFIRST_SYNC_RETRY_MS`: set `sync.archiveDays` and `sync.retryMs` in `~/.alignfirst/settings.json` instead.

### Patch Changes

- f120ea7: Fixed the `alignfirst sync` lock: two runs taking over the lock of a dead process could both hold it, and a run killed while creating the lock left it busy. A run of version 0.26 or older on the same work files can still take the lock from a newer run that has just taken it over.
- ce3ed27: Asked for every ticket ID in the commit message when the work covers several tickets.
- ce3ed27: Asked for concise discussion questions that carry their own context in the AAD and spec protocols.
- ce3ed27: Taught the assistant to carry a ticket to the end when the user hands over a spec or a plan without naming an action.
- 7eb5c58: Fixed cleanup of deleted worktrees when the main manifest declares no `workspace.purge`.
- Updated dependencies [5ff1c55]
- Updated dependencies [f120ea7]
- Updated dependencies [f120ea7]
- Updated dependencies [7eb5c58]
- Updated dependencies [f120ea7]
- Updated dependencies [f120ea7]
  - @alignfirst/workspace@0.44.0
  - @alignfirst/docmap@0.14.0

## 0.26.0

### Minor Changes

- ef4f0bc: Added the AlignFirst Assistant, formerly the `aligndev` CLI: the commands `assistant guide`, `assistant context` (formerly `assistant-instructions`), `code` and `project`, configured in `~/.alignfirst/settings.json`, and the `alassistant` skill. The session directories become `_sessions`, the registry keys `assistant` and `items._sessions`, and the harness variable `ALIGNFIRST_ASSISTANT_HARNESS`; the former names keep working until version 1, and `alignfirst setup guide upgrade` replaces them. Pinning is supported from this version, without a pre-merge `aligndev` or `alignfirst` beside it.

## 0.25.0

### Minor Changes

- 88ae1f0: Added the `cliVersion` pin, which requires an exact CLI version in a project or on a machine; see `alignfirst setup guide pin`.

### Patch Changes

- 89da091: A project-local workspace runtime is now ignored through a single `.data` rule, which `setup init` writes and the `upgrade-data-dir` topic puts in place of `.local-wt`. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`. `setup init` and the `setup` report count only ignore rules without a trailing slash, such as `.plans` or `.data`.
- Updated dependencies [89da091]
  - @alignfirst/workspace@0.43.1

## 0.24.0

### Minor Changes

- fa0386f: `setup init` now ignores `.data/logs/` and `.data/workspace-registry`, and the conventions name these paths, or `.data` when the whole directory is ignored. A clone still on `.local-wt` gets a warning and the `upgrade-data-dir` setup topic. The AlignDev playbook names `.data`.
- fa0386f: Made the setup guide install the Bun variant of the skills for a Bun caller.

### Patch Changes

- fa0386f: Moved the agent attribution rule to its own convention line, which now covers PR/MR descriptions and comments; the AlignDev playbook now points to `alignfirst setup`.
- Updated dependencies [fa0386f]
  - @alignfirst/workspace@0.43.0

## 0.23.1

### Patch Changes

- 67e5924: Limited the message that launches a protocol to the protocol's input in the delegation guide, and moved the check-scoping rule into the plan and AAD protocols.

## 0.23.0

### Minor Changes

- ec9752a: Added the `aligndev-settings` setup topic, the reference of `aligndev.settings.json` that the `aligndev` README used to hold. The setup guides point to it instead of the README.

### Patch Changes

- ec9752a: The setup guide no longer points to a package README, and lists the built-in aliases of an `agy` profile without `flash`.

## 0.22.2

### Patch Changes

- 25054b5: Documented `projectsRoot` for project creation, onboarding and removal in the `coding-agent-assistant` setup topic.

## 0.22.1

### Patch Changes

- b8fd442: The `upgrade` setup topic no longer names example model versions.
- 880b4dd: The setup guide covers the declared models of AlignDev: the `coding-agent-assistant` topic, and "Declare AlignDev Pi Models" and "Declare AlignDev Antigravity Models" in the `upgrade` topic.
- fc926fc: On a Node.js below the supported minimum, a failed command now ends with a hint: upgrade Node.js, or run the CLI with `bunx --bun`.
- Updated dependencies [fc926fc]
- Updated dependencies [b8fd442]
  - @alignfirst/docmap@0.13.1
  - @alignfirst/workspace@0.42.3

## 0.22.0

### Minor Changes

- 32f7399: `ASSISTANTS.md` became the assistant guide. `assistantInstructionsFile` is deprecated: `alignfirst setup guide upgrade` describes the rename.

### Patch Changes

- be54e52: Documented, in the `coding-agent-assistant` setup topic, a coding-agent assistant that works on projects outside its starting directory.

## 0.21.0

### Minor Changes

- 859f368: Added Antigravity CLI to the setup guides.
- 0e14889: Added `alignfirst config --json <dir>...`, which reports several project directories in one call.

### Patch Changes

- 859f368: Defaulted AlignDev setup to a coding agent unless the user explicitly mentions OpenClaw.

## 0.20.0

### Minor Changes

- 6c3f56f: The `review` protocol accepts a starting commit, to review only the commits added after it, and gains a light form, a single pass that a minor change gets by default. Review files record the reviewed commit.

### Patch Changes

- 6c3f56f: The `coding-agent-assistant` setup topic describes the `efforts` and `defaultEffort` profile keys.
- 1c318ff: Updated the setup topics for AlignDev's harness settings and marker-free project inventory; the `upgrade` topic converts existing settings and markers.
- 377dd89: The `upgrade` setup topic notes that AlignDev still reads a profile's `agent` as `harness`, with a deprecation warning.

## 0.19.0

### Minor Changes

- e5e9e26: Added the `setup` commands, which replace the `alignfirst-setup-guide` skill: `setup` reports the project state and prints the setup guide, `setup guide <topic>` prints a topic, `setup init` adopts the protocols, and `setup instructions` checks or writes the bootstrap section. Added an `Instructions` check to `doctor`, a setup pointer to `context`, and `--default-location` and a repeatable `--item <name>=<location>` to `companion register`.

### Patch Changes

- Updated dependencies [e5e9e26]
  - @alignfirst/workspace@0.42.2

## 0.18.1

### Patch Changes

- eececc9: `alignfirst doctor` reports the `aligndev` skill at info level.

## 0.18.0

### Minor Changes

- d440e00: Added workspace guidance and configured development-server commands to context and assistant instructions. Improved Docmap help and added a programmatic option to omit the root example from short help.

### Patch Changes

- d440e00: Fixed context and Docmap to select project documentation when invoked from nested directories, preserving explicit `--root` overrides.
- Updated dependencies [d440e00]
  - @alignfirst/docmap@0.13.0
  - @alignfirst/workspace@0.42.1

## 0.17.0

### Minor Changes

- 55705b8: Renamed `developerInstructions` to `assistantInstructionsFile` and `developer-instructions` to `assistant-instructions`. Deprecated inputs remain supported with stderr warnings; JSON reports use the new names. Upgrade AlignFirst and AlignDev together. Configuration `schemaVersion` remains 1.

## 0.16.0

### Minor Changes

- 3611bd2: Added multi-stack workspace/dev commands, unified `alignfirst.json`/`.jsonc` configuration, companion recipes/runtime storage and explicit developer instructions. Before upgrading, follow `docs/upgrading-multi-stack-workspaces.md` to account for resources and convert retired wrappers, settings, script context and runtime state together.

### Patch Changes

- Updated dependencies [3611bd2]
  - @alignfirst/workspace@0.42.0

## 0.15.0

### Minor Changes

- 8d9b706: Added `ticket --cycle <letter>` to number the next files within a chosen cycle. Planning now reuses the spec's cycle by default. Plans now name their handover file explicitly instead of asking the implementing agent to derive it.
- 8d9b706: Added Bun CLI execution with runtime-preserving follow-up commands. Use `bunx --bun` for published CLIs or `bun --bun run` for project scripts on Bun-only hosts.

### Patch Changes

- 8d9b706: `sync` retries when work files change during synchronization instead of failing.
- Updated dependencies [8d9b706]
  - @alignfirst/docmap@0.12.0

## 0.14.1

### Patch Changes

- bed9a51: The spec guide gives weight to simplicity when recommending an approach.
- bed9a51: Made work-file sync retry concurrent updates, keep running session logs local, restore local commits after unresolvable conflicts, and let stalled network transports time out.

## 0.14.0

### Minor Changes

- d094c7d: Refused effective work files tracked by the project's own repository and added `plans check --json`.

### Patch Changes

- d094c7d: Clarified that specs and plans should be concise and proportionate to the task.

## 0.13.2

### Patch Changes

- 6d1eaa2: Tightened the spec and plan protocols: verification leaves the spec for the plan, the size of the work decides the split, and the plan review keeps only what the task needs.

## 0.13.1

### Patch Changes

- 205715a: Unknown and obsolete properties in `.alignfirst.json` and the companion registry are now ignored with warnings on stderr. Companion registration and removal preserve unrelated raw settings. Recognized settings remain validated, and `config --json` keeps stdout clean.

## 0.13.0

### Minor Changes

- 85aa30f: Added named coding profiles, project profile selection, account-isolated resume and explicit native quota sources. Convert former direct `code` launch settings to `code.profiles`; profile-aware delegation requires the new AlignFirst report contract. Added global Pi skill diagnostics and root Pi extension entries without `:dist` display suffixes. Preserved distinct run files during concurrent launches and handled disappearing Linux processes during Pi cleanup.

## 0.12.1

### Patch Changes

- 081c019: Organized spec and AAD discussions by stable topic numbers (T1, T2), with numbered follow-up questions (T1.1, T1.2) and unresolved questions kept open under their topic. Updated AlignDev's delegation guide to use the same labels when answering.

## 0.12.0

### Minor Changes

- c2fc7c6: `plans.folder` in `.alignfirst.json` is now `plans.repositoryFolder`. The old key still works, with a deprecation warning on stderr and in `alignfirst doctor`; follow "Rename the Work-Files Folder Setting" in the alignfirst-upgrade reference. `alignfirst config --json` reports the new key either way. `aligndev` reads it, and still reads `plans.folder` from an older `alignfirst`. The `alignfirst` README's manual setup now has two steps, and its companion section points to the setup guide.

## 0.11.0

### Minor Changes

- 9835d7e: Breaking: the companion registry now lists `projects`, each with an explicit companion `dir` and optional `items` settings (`"companion"`, `"project"` or `"auto"`). `companion register --dir <path>` places a new companion anywhere; `companion unregister --remove-dir` deletes only a directory inside `~/.alignfirst/companions`. An existing registry with `paths` must be converted, as the setup guide's upgrade reference describes.

### Patch Changes

- Updated dependencies [9835d7e]
  - @alignfirst/docmap@0.11.2

## 0.10.0

### Minor Changes

- 77ad859: Dropped the `arktype` and `semver` dependencies. The `cli` field of `.alignfirst.json` now accepts full `x.y.z` versions with `^`, `~`, `>=`, `>`, `<=`, `<` or `=`, joined by spaces or `||`; other ranges are rejected.

## 0.9.0

### Minor Changes

- de96381: Registry keys now match a project's main worktree only: replace a parent-directory key with one entry per project (`alignfirst doctor` warns about keys that match nothing). Renamed `alignfirst companion add` to `companion register`: it creates the companion directory only with `--create-dir`, and refuses a project whose companion directory another key uses. Added `alignfirst companion unregister`, which removes the directory with `--remove-dir` (`--force` when not empty).
- de96381: Replaced `.alignfirst.md` with `.alignfirst-instructions/context.md`: move the file there.

## 0.8.0

### Minor Changes

- e5ac2f5: Reworked the protocol guides: calmer wording with each hard rule stated once through its trigger, and a Discuss step for spec and AAD that keeps the developer aware of the findings and hands them the decisions that matter. Every decision is a numbered question with a recommendation.

### Patch Changes

- e5ac2f5: The code reviewers look for how the change goes wrong: a posture sentence in the common rules, signals for removed code, deleted or skipped tests, fixes that add code instead of removing the cause, and guards for impossible cases. The intent reviewer questions a diff that adds more lines than it removes.

## 0.7.0

### Minor Changes

- 2245262: Moved the companion registry from `~/.alignfirst/companions.json` to `~/.alignfirst/companions/registry.json`, so a symlink at `~/.alignfirst/companions` moves it with the companions. Added `alignfirst companion add`, which registers the current project and creates its companion directory.

## 0.6.0

### Minor Changes

- 393b05a: Moved `companions.json` to `~/.alignfirst/companions.json`. Removed its `root`: the companions live in `~/.alignfirst/companions`.

## 0.5.0

### Minor Changes

- 7af8fd1: Added companion directories, declared in `~/.config/alignfirst/companions.json`, to keep a project's AlignFirst files outside its repository. A separate `_aligndev` session tree is archived and restored along with `.plans`. `alignfirst context` now prints the project instructions from `.alignfirst.md`. In `alignfirst config --json`, `source: "project"` replaced `"root"`, and the report gained `companion` and `locations`.

### Patch Changes

- 7af8fd1: The work-file archive now sweeps the no-ticket session files of `aligndev code`, under `.plans/_aligndev/`.
- Updated dependencies [7af8fd1]
  - @alignfirst/docmap@0.11.1

## 0.4.0

### Minor Changes

- 30b9db6: Moved to the `@alignfirst` npm scope. `alignfirst` itself stays unscoped, and the previous names are deprecated and receive no further releases.
  
  Replace the `@paleo/` prefix in your dependencies, then in the two scaffolded files that hardcode the scope as a path: the `include` of `./node_modules/@alignfirst/openclaw-test/docker-compose.yml` in `docker-compose.yml`, and `plugins.load.paths` under `node_modules/@alignfirst/openclaw-{discord,slack}-mock` in `openclaw.json`. A bumped dependency alone leaves `openclaw-test env up` failing on a missing Compose include, with the mock channels unloaded.

### Patch Changes

- 30b9db6: Added the `homepage` field pointing to https://alignfirst.paroi.tech, and a link to the product page in the README of each presented product.
- Updated dependencies [30b9db6]
- Updated dependencies [30b9db6]
  - @alignfirst/docmap@0.11.0

## 0.3.2

### Patch Changes

- ab0b032: Improved guidance for read-only question results and ticket catch-up context.

## 0.3.1

### Patch Changes

- fa78b2f: A failing git command now reports git's own message instead of pointing at output that was never printed, and names the subcommand that failed rather than a leading global option.
- fa78b2f: Renamed the container concept in every message and document to "work files": the conventions line now starts with `Work files:`, `sync` reports "Work files synchronized", `doctor` shows a "Work files" section, and the team repository is called the work-files repository. The `.plans` directory, the `plans` command and the `plans` config key keep their names.

## 0.3.0

### Minor Changes

- bf37177: `alignfirst sync` preserves conflicting documents separately, keeps published filenames stable, and retains original contents for supported rename and delete conflicts. Rebases that need manual resolution stop before pushing. Automatic archival retains recent files and archives stale sessions, including interrupted runs.

### Patch Changes

- bf37177: Made the no-agent-coauthoring convention override session instructions and cover generated-by footers.

## 0.2.1

### Patch Changes

- 348c407: Improved README.

## 0.2.0

### Minor Changes

- dda71dd: Detected side tickets from branches, used branch templates for ticket detection, accepted explicit ticket IDs outside the configured pattern, and validated `--next` filenames before reserving side tickets.

### Patch Changes

- dda71dd: Reworded the plans convention in `context`: dropped the misleading "keep it out of product commits" and explained why shared plans need `sync`.

## 0.1.1

### Patch Changes

- 6d72df2: Tightened merge conflict resolution and validation guidance.

## 0.1.0

### Minor Changes

- 44e1f9e: Initial release of the AlignFirst CLI.

### Patch Changes

- Updated dependencies [44e1f9e]
  - @alignfirst/docmap@0.10.0
