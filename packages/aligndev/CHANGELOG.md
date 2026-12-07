# aligndev

## 0.39.0

### Minor Changes

- ef4f0bc: Final release: `aligndev` is merged into `alignfirst` as the AlignFirst Assistant. Every command prints an upgrade notice and fails; run `npx -y alignfirst setup` (or `bunx --bun alignfirst setup` with Bun) to upgrade.

## 0.38.0

### Minor Changes

- 88ae1f0: Added the `cliVersion` pin, which requires an exact CLI version in a project or on a machine; see `alignfirst setup guide pin`.

### Patch Changes

- 89da091: A project-local workspace runtime is now ignored through a single `.data` rule, which `setup init` writes and the `upgrade-data-dir` topic puts in place of `.local-wt`. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`. `setup init` and the `setup` report count only ignore rules without a trailing slash, such as `.plans` or `.data`.
- Updated dependencies [89da091]
  - @alignfirst/workspace@0.43.1

## 0.37.3

### Patch Changes

- fa0386f: Moved the agent attribution rule to its own convention line, which now covers PR/MR descriptions and comments; the AlignDev playbook now points to `alignfirst setup`.
- fa0386f: `setup init` now ignores `.data/logs/` and `.data/workspace-registry`, and the conventions name these paths, or `.data` when the whole directory is ignored. A clone still on `.local-wt` gets a warning and the `upgrade-data-dir` setup topic. The AlignDev playbook names `.data`.
- Updated dependencies [fa0386f]
  - @alignfirst/workspace@0.43.0

## 0.37.2

### Patch Changes

- 67e5924: Limited the message that launches a protocol to the protocol's input in the delegation guide, and moved the check-scoping rule into the plan and AAD protocols.

## 0.37.1

### Patch Changes

- ec9752a: Removed `flash` from the built-in aliases of an `agy` profile: Antigravity no longer serves that model. The `gemini` family of a Pi profile keeps it.
- ec9752a: Rewrote the README around installation and usage. The settings reference moved to `alignfirst setup guide aligndev-settings`, and the delegation guide points to it.

## 0.37.0

### Minor Changes

- 25054b5: A coding-agent assistant can now create a project, onboard a repository and remove a project; these require `projectsRoot` in the settings. Onboarding accepts a repository already on disk or without a remote.

### Patch Changes

- bd96b31: The assistant's guide now covers a coding-agent session started outside any Git repository, and applies the tracker's word to compound terms such as _issue directory_.
- 4406ace: Unified the assistant's guides across OpenClaw and coding-agent sessions. Work on several projects now runs as one task per project in every context, the workspace setup decides the workplace in one step, and a finished run is read with `aligndev code status --result`.

## 0.36.0

### Minor Changes

- 880b4dd: Added model aliases that follow the newest version: the `{latest}` placeholder in a model selector, the Pi profile key `modelFamilies`, the Antigravity aliases `carbon`, `neon`, `hydrogen` and `flash`, and `aligndev code models [--refresh]`. AlignDev remembers the model list of each profile in `~/.alignfirst/aligndev.store.sqlite`, refreshed daily and after a native CLI upgrade. Breaking: `aligndev` requires Node.js 22.13; a Pi profile accepts only the models it declares; an Antigravity profile accepts only its built-in aliases and declared names. Convert the settings before or with the upgrade: see "Declare AlignDev Pi Models" and "Declare AlignDev Antigravity Models" in `alignfirst setup guide upgrade`. A host that runs `npx -y aligndev` without a version pin gets this release at once. The playbook says _side issue_ where the tracker says _issue_.

### Patch Changes

- fc926fc: On a Node.js below the supported minimum, a failed command now ends with a hint: upgrade Node.js, or run the CLI with `bunx --bun`.
- Updated dependencies [fc926fc]
- Updated dependencies [b8fd442]
  - @alignfirst/docmap@0.13.1
  - @alignfirst/workspace@0.42.3

## 0.35.0

### Minor Changes

- be54e52: Allowed a coding-agent assistant to carry tasks on several projects, each designated by a path, without leaving its starting directory. Simplified the playbook: shorter guides with fewer repeated instructions, and the assistant's own questions to the user are now numbered `A1`, `A2`…, while the agent's keep their `T` number. The assistant now runs a wait on a CI run, a deployment or a review in the background, so the session stays available. A run that ends with `auth_required` now prints the exact login command of its profile, also recorded in the session file and shown by `aligndev code --help`; `aligndev guide code` no longer carries login guidance.
- 32f7399: Added global assistant instructions: `aligndev guide` prints the optional `~/.alignfirst/ASSISTANTS.md`. This release requires the matching `alignfirst`, which always reports the location of the project's assistant guide.

## 0.34.0

### Minor Changes

- 859f368: Added Antigravity CLI (`agy`) as a coding agent and as an assistant's harness.
- 859f368: Filtered the guides to the instructions of the assistant's harness, and stopped passing `AI_AGENT` and every harness's session variables to the coding agent.
- 0e14889: Breaking: `aligndev project free-ports` requires `--within <first>..<last>`, and the `portRange` setting is retired (ignored with a warning). Added `aligndev project ports` to print the claimed port ranges. Both commands report projects with an unreadable configuration as unknown ranges. Requires the matching `alignfirst` release.

### Patch Changes

- 4e29dfe: Split the working-session guide into a core and five runbooks (`side-ticket`, `change-wrap-up`, `code-review`, `workspace-cleanup`, `project-rules`), so every guide stays within the inline output limit of the assistant's harness.
- 4e29dfe: The assistant now merges the base branch into an in-place branch without asking, and pushes the merge when the branch is already on the remote. A review of someone else's branch skips the base merge.

## 0.33.0

### Minor Changes

- 6c3f56f: Added effort selection: `aligndev code new` and `resume` accept `--effort <level>`, and coding profiles accept `defaultEffort` and `efforts`.
- 1c318ff: Breaking: the assistant's harness is resolved at each invocation, from `ALIGNDEV_ASSISTANT_HARNESS`, the detected coding agent or OpenClaw's exec runtime, and the `platform` setting is retired. Profiles name their `harness` instead of `agent`; `code.profile` gives way to the assistant profile's `defaultAgentProfile` or `code.fallbackProfile`, with new `openclaw` and `disabled` profiles. The coding agent no longer inherits npm launcher variables. The project inventory scans Git repositories without `.alignfirst-projects.json` markers, and `project free-ports` looks up the settings' `portRange`; `project init` and `--range` are removed.

### Patch Changes

- 377dd89: A settings profile that still names its `agent` instead of `harness` loads again: `agent` reads as `harness`, with a deprecation warning on stderr. The settings file is not rewritten.
- 6c3f56f: Made the assistant's own code review proportionate: the playbook skips it for a small, low-risk change, limits it to the commits added since the branch's last review, names the review form when it knows more than the diff shows, and runs the recheck only after an Important fix or a fix that went beyond the findings.

## 0.32.0

### Minor Changes

- 91c08f2: Gave the assistant the `❓ T1` topic convention for its questions to the user; a question escalated from the agent keeps the agent's topic number.
- e5e9e26: Moved the playbook's project preparation to the `alignfirst setup` guide and `alignfirst companion register --item`; the `alignfirst-setup-guide` skill is no longer needed. OpenClaw deployments use the new `aligndev-openclaw-setup` skill.

### Patch Changes

- 0696775: Renamed the guide's heredoc delimiter from `ALIGNDEV_MESSAGE` to `END_ALIGNDEV_MESSAGE`, so it reads as the end of the message.
- Updated dependencies [e5e9e26]
  - @alignfirst/workspace@0.42.2

## 0.31.1

### Patch Changes

- d440e00: Added workspace guidance and configured development-server commands to context and assistant instructions. Improved Docmap help and added a programmatic option to omit the root example from short help.
- Updated dependencies [d440e00]
  - @alignfirst/docmap@0.13.0
  - @alignfirst/workspace@0.42.1

## 0.31.0

### Minor Changes

- 55705b8: Renamed `developerInstructions` to `assistantInstructionsFile` and `developer-instructions` to `assistant-instructions`. Deprecated inputs remain supported with stderr warnings; JSON reports use the new names. Upgrade AlignFirst and AlignDev together. Configuration `schemaVersion` remains 1.

### Patch Changes

- 55705b8: Scoped automated checks and development tooling to the task's needs, reusing valid results and skipping unnecessary work.
- 55705b8: Recommended returning to the original review session after fixes, with the assistant deciding how to handle further feedback.
- 55705b8: Updated Pi compatibility to 1.4.0.

## 0.30.1

### Patch Changes

- 06e5847: Updated Claude Code parent launch guidance to set an explicit background timeout.

## 0.30.0

### Minor Changes

- 3611bd2: Added multi-stack workspace/dev commands, unified `alignfirst.json`/`.jsonc` configuration, companion recipes/runtime storage and explicit developer instructions. Before upgrading, follow `docs/upgrading-multi-stack-workspaces.md` to account for resources and convert retired wrappers, settings, script context and runtime state together.

### Patch Changes

- Updated dependencies [3611bd2]
  - @alignfirst/workspace@0.42.0

## 0.29.0

### Minor Changes

- 8d9b706: Added OpenClaw app conversations as a third surface. On the openclaw platform, `aligndev guide` takes `--channel <slack|discord|app>`: every playbook topic requires it, and `guide code` defaults to `app`. `message-tool` replaces `slack-message-tool` and `discord-message-tool`. App conversations and coding-agent sessions share the workplace cases of the setup runbook.
- 8d9b706: Added `aligndev worktree setup` to prepare existing worktrees, including those created by external tools, with shared work files and safe, idempotent retries.
- 8d9b706: Added Bun CLI execution with runtime-preserving follow-up commands. Use `bunx --bun` for published CLIs or `bun --bun run` for project scripts on Bun-only hosts.

### Patch Changes

- 8d9b706: Concurrent first launches no longer fail to read the machine identity.
- Updated dependencies [8d9b706]
  - @alignfirst/docmap@0.12.0

## 0.28.1

### Patch Changes

- bed9a51: Fixed interrupted-run detection to leave sessions from other machines and older installations untouched.
- bed9a51: The playbook no longer decides whether a pull request is a draft or ready; the assistant's workspace instructions set that preference.
- bed9a51: A run is now written as `<stamp>.running.md` and renamed to `<stamp>.md` when it ends, so work-file sync can leave running logs out by name. `code status` accepts either name.

## 0.28.0

### Minor Changes

- d094c7d: Added lightweight `aligndev worktree add/list/remove` commands and assistant workflows for projects without workspace tooling, with shared work files and approval-gated companion preparation. Upgrade AlignFirst alongside AlignDev to support `plans check --json`, including a project's local `alignfirst` dependency when used through npm/npx.

### Patch Changes

- d094c7d: Stated what a delegated message carries, and made the review fix step send its message as it is and challenge the findings.

## 0.27.0

### Minor Changes

- 6d1eaa2: Added `configDir: null` to force native-default directory selection for coding profiles and native quota sources.

## 0.26.0

### Minor Changes

- 205715a: Added automatic singleton-profile selection and per-agent profile-local `default` flags. Unknown or obsolete settings now warn on stderr and are ignored. Convert retired launch fields and `code.defaultProfiles` maps manually, preserving profile names. Historical unnamed resumes retain built-in defaults.

## 0.25.0

### Minor Changes

- 85aa30f: Added named coding profiles, project profile selection, account-isolated resume and explicit native quota sources. Convert former direct `code` launch settings to `code.profiles`; profile-aware delegation requires the new AlignFirst report contract. Added global Pi skill diagnostics and root Pi extension entries without `:dist` display suffixes. Preserved distinct run files during concurrent launches and handled disappearing Linux processes during Pi cleanup.

### Patch Changes

- 09cf1ce: Kept `code status` available with invalid settings, added command and version diagnostics for missing or incompatible AlignFirst CLIs, and preserved completed responses before later acknowledgements, failures or termination diagnostics in session results.

## 0.24.0

### Minor Changes

- cef29c6: Added Pi coding-agent delegation, quiet execution, result-only status retrieval, and persistent Pi assistant guidance using the separate background extension.

## 0.23.3

### Patch Changes

- 081c019: Organized spec and AAD discussions by stable topic numbers (T1, T2), with numbered follow-up questions (T1.1, T1.2) and unresolved questions kept open under their topic. Updated AlignDev's delegation guide to use the same labels when answering.

## 0.23.2

### Patch Changes

- c2fc7c6: `plans.folder` in `.alignfirst.json` is now `plans.repositoryFolder`. The old key still works, with a deprecation warning on stderr and in `alignfirst doctor`; follow "Rename the Work-Files Folder Setting" in the alignfirst-upgrade reference. `alignfirst config --json` reports the new key either way. `aligndev` reads it, and still reads `plans.folder` from an older `alignfirst`. The `alignfirst` README's manual setup now has two steps, and its companion section points to the setup guide.

## 0.23.1

### Patch Changes

- 24dd745: A run without a protocol no longer blocks a protocol run, and two protocol runs can no longer share a ticket from different worktrees.
- 24dd745: Coding agents now wait for their subagents and background commands before ending a run.

## 0.23.0

### Minor Changes

- 9835d7e: Breaking: the settings file is now `~/.alignfirst/aligndev.settings.json`; move `~/.alignfirst/aligndev.config.json` there. New `code.defaultModel` sets the default model of new sessions, and a resumed session keeps its model. The project's companion directory is always writable for the coding agent. The playbook no longer runs a `remote` setup profile, and the project guide follows the new companion registry and dev-server port range.

## 0.22.1

### Patch Changes

- 77ad859: Dropped the `arktype` dependency.
- 77ad859: Requires alignfirst 0.9.0 or later. An older alignfirst in a project is reported as an issue on that project, and no longer stops the inventory commands.
- 77ad859: Raised the context threshold for planning in the spec session from 150k to 160k tokens.

## 0.22.0

### Minor Changes

- de96381: `aligndev project status` resolves a relative path against the working directory, so `status .` works from a project. Renamed the `.alignfirst.md` companion item to `.alignfirst-instructions`. The playbook unregisters a project's companion before removing the project, and deletes the companion directory when the user chooses to.

### Patch Changes

- de96381: Renamed the AlignFirst Dev Kit to AlignDev; its OpenClaw deployment is AlignDev for OpenClaw. The product page moved to <https://alignfirst.paroi.tech/aligndev>.

## 0.21.0

### Minor Changes

- 24f0212: The coding-agent assistant works in the session's directory and branch, asks before moving uncommitted work, and reads `README.md` when the project has no `DEVELOPERS.md`.

### Patch Changes

- 24f0212: Fixed the Discord channel handoff, which could post a line in the new thread ahead of the starter.

## 0.20.2

### Patch Changes

- e5ac2f5: The delegation guide describes the coder's numbered questions and how to answer or accept them.

## 0.20.1

### Patch Changes

- 2245262: The playbook now registers a project through `alignfirst companion add` before preparing it through its companion, instead of asking the operator for an entry.
- 2245262: On OpenClaw, the starter is the channel turn's reply: the turn ends on `NO_REPLY` instead of a pointer to the thread, which Discord posted inside the thread. On Discord, `thread-create` opens the thread without content and `thread-reply` posts the starter.

## 0.20.0

### Minor Changes

- 393b05a: Moved the config to `~/.alignfirst/aligndev.config.json`. A relative `projectsRoot` now resolves against `~/.alignfirst/`.
- 393b05a: Made `~/.alignfirst/aligndev.config.json` optional: `platform` defaults to `codingAgent`, and `code.agent` defaults to the coding agent that runs `aligndev`, Claude Code or Codex.

### Patch Changes

- 393b05a: The playbook now calls the coding agent it launches "the agent".
- 393b05a: Supported Node 22.11 and later.

## 0.19.0

### Minor Changes

- 7af8fd1: Added the `codingAgent` platform: a Claude Code or Codex session acts as the assistant on one project, started by the new `aligndev` skill. `aligndev` now runs through `npx`, and then prints and runs `npx -y aligndev` and `npx -y alignfirst`. The config now requires `platform` and `code`.
- 7af8fd1: Added companion directory support. `aligndev code` writes its session files where `alignfirst config` locates them, makes the companion writable for the coder, and gives a new session the project context. `aligndev project` lists every Git main worktree as a project, except a work-files clone, and reports its companion directory.
- 7af8fd1: Released `aligndev`, which replaces `@alignfirst/alcode` and `@alignfirst/alproject` and ships the assistant playbook: `aligndev code`, `aligndev project` and `aligndev guide`, configured through `~/.config/alignfirst/aligndev.config.json`. Session files move from `_alcode/` to `_aligndev/`: rename the existing directories to resume earlier sessions.
