---
title: AlignFirst Assistant Architecture
summary: How the assistant commands of `alignfirst` work internally — settings, coding sessions and adapters, non-interactive assistants and dispatchers, unified workspace delegation, project inventory and port claims.
read_when:
  - onboarding to the AlignFirst Assistant code
  - changing how `alignfirst code` launches, tracks or terminates a coding agent
  - changing session files, `alignfirst code status` or the `_sessions` location
  - changing `~/.alignfirst/settings.json` or how it loads
  - changing assistant workspace preparation or cleanup instructions
  - changing how the assistant's harness or the guide platform is resolved
  - changing the render facts of the guide, the entry guide or the `dispatcher` topic
  - changing the `assistant` or `dispatcher` section of `alignfirst.json`, or `alignfirst assistant context`
  - changing the project inventory, its scan or port claims
  - adding a coding agent
  - changing the model memory or the remembered model lists
  - changing the compatibility layer of the former `aligndev` names
  - changing the caller identity or the live registry
  - changing non-interactive assistants, the dispatcher, `alignfirst assistant new|resume|status|tree` or the role of a run
---

# AlignFirst Assistant Architecture

The AlignFirst Assistant is the part of the `alignfirst` CLI that an assistant uses: `assistant guide` prints the playbook, `assistant context` the project's assistant instructions, `code` delegates work to a coding agent, `assistant new|resume|status|tree` start and follow non-interactive assistants, and `project` inventories the host's projects. The assistant also uses AlignFirst's unified workspace lifecycle. Its users are agents, so `--help` and the guides are the user reference. This document covers what they leave out. The [README](../packages/alignfirst/README.md#alignfirst-assistant) covers installation and usage; `alignfirst setup guide settings` documents the settings.

## Vocabulary

The code, the help, the guides and the docs give each notion one name.

| Term | Meaning |
| --- | --- |
| assistant | The session that talks with the user and delegates the coding to agents. An assistant that works on a request carries its ticket. |
| dispatcher | A kind of assistant. It hands the tickets of one or several projects to assistants, each on a ticket of its own, and tracks them. It requests a spec for a ticket that leaves a decision open, asks the user on the ticket board, and relays answers and reviews. It carries no ticket and holds no authority on the work. |
| start place | The project where the session of a dispatcher started. Every dispatcher setting comes from it: the `dispatcher` section of its `alignfirst.json` and its `ASSISTANTS.md`. The guides name its path START_PATH. |
| user | The person who decides on the work of an assistant. |
| decider | A person whose comment or review a dispatcher takes as the user's: one that the `ASSISTANTS.md` of the start place names, else one with write access to the tracker, or to the repository of a PR/MR. |
| interactive | Said of an assistant the user talks to in its conversation. |
| non-interactive | Said of an assistant started by `alignfirst assistant new`: nobody answers during its run. A dispatcher, a person or an automation started it. |
| question channel | How a dispatcher asks the user: the text of `dispatcher.questionChannel` in the `alignfirst.json` of its start place. A non-interactive assistant has none: it leaves its questions in its report. |
| owner | The caller of the CLI that a run or a watch belongs to. |
| headless | Said of a harness that runs without its user interface, such as `codex exec`. A fact about the harness, never about the assistant. |
| entry guide | The page `alignfirst assistant guide` prints without a topic. |
| review lead | In the review protocol (`alignfirst guide review`), the agent that scopes the review, runs the reviewers and writes the report. |
| simplification pass | The AAD session an assistant runs when the fixes of a review loop inflated a change. It challenges the over-engineering. |

The pairs are independent: a dispatcher is interactive or non-interactive, as any assistant. The relation to a dispatcher is said with a verb or a possessive, as in "the assistants it started".

## Source Structure

Paths are relative to `packages/alignfirst`.

| Path | Responsibility |
| --- | --- |
| `src/assistant/assistant-cli.ts` | The `assistant` group: `guide`, `context`, and the routing of `new`, `resume` and `status` to the `code` engine. |
| `src/assistant/tree.ts` | `alignfirst assistant tree`: the running assistants that the caller started, from the live registry. |
| `src/assistant/assistant-settings.ts` | The `assistant` section of `alignfirst.json`, with its defaults. |
| `src/assistant/dispatcher-settings.ts` | The `dispatcher` section of `alignfirst.json`, with its defaults. |
| `src/assistant/harness.ts` | The assistant's harness, resolved at each invocation, and the guide platform derived from it. |
| `src/assistant/guide/` | `alignfirst assistant guide [--channel <surface>]`: topics by context and the template renderer. |
| `src/assistant/guide/global-instructions.ts` | The global section of the entry guide, built from `~/.alignfirst/ASSISTANTS.md`. |
| `src/settings.ts` | `~/.alignfirst/settings.json`: one document, valid or warning, and the old settings file. |
| `src/code/` | `alignfirst code` (`code-cli.ts`): arguments, prompt, run, session file, adapters, models, quota. The engine of `assistant new`, `resume` and `status` too. |
| `src/code/run-role.ts` | The role of a run, `agent` or `assistant`, and the command group that owns it. |
| `src/code/code-settings.ts` | The shape of the `code` section and the load-time checks of a profile. |
| `src/code/code-config.ts` | Reference validation, effective selection and child environment. |
| `src/code/harness-environment.ts` | Each coding agent's markers, session variables and native directory variable, read by detection and by the child environment. |
| `src/delegated-agent.ts` | The guards against delegated agents, and against an assistant started without `--dispatcher` or an OpenClaw caller for `assistant new` and `resume`. |
| `src/caller-identity.ts` | The session that calls the CLI, which owns watches. |
| `src/activity.ts` | The live registry: one record per long command running on the machine. |
| `src/process-probe.ts` | Whether a recorded process is conclusively gone, for session files and the registry. |
| `src/watch/` | `alignfirst watch`; see [Watch Architecture](watch-architecture.md). |
| `src/memory/` | The model memory: the SQLite adapter and the `store` table. |
| `src/project/` | `alignfirst project` (`project-cli.ts`): discovery, status, port claims and free-port lookup. |
| `src/legacy-names.ts` | The detector of the former names, for `doctor` and the `setup status` report. |
| `@alignfirst/workspace/git` | Shared Git inventory/path helpers; lifecycle commands belong to `alignfirst workspace`. |
| `templates/assistant/` | The entry guide, the playbook and its topics (`playbook/`), and the guides (`code.md`, `project.md`), rendered per platform and surface. |

The package has two command forms, resolved once per invocation through `@alignfirst/docmap/invocation`. `ctx.form` is the caller's own form: `npx -y alignfirst` under npm, the bare `alignfirst` from a direct launch under Node.js or Bun. Templates render it through `{{CMD}}`, and delegated prompts use it too. `ctx.runnerForm` is the caller's package runner with an explicit package, `npx -y alignfirst` or `bunx --bun alignfirst` from a direct launch: it names a command that must run without the installed CLI, such as `install`. The native coding agent keeps its own executable policy and prerequisites.

The assistant commands call the rest of the package in-process. `readConfigReport` and `reportDirectory` (`src/commands/config.ts`) give the configuration reports, `checkEffectivePlans` (`src/commands/plans.ts`) the work-files gate, `openTicket` and `renderTicketCatchup` (`src/commands/ticket.ts`) and `reserveSideTicket` (`src/plans/ticket.ts`) the tickets, and `runContext`, with its output captured, the companion context. The entry of each group converts the errors into `CliError` through `toCliError` (`src/cli-error.ts`), which keeps the exit codes.

A render has a platform and a surface under `openclaw` (`--channel slack|discord|app`). The platform derives from the assistant's harness: `openclaw` for the `openclaw` harness, `codingAgent` otherwise. Under `codingAgent`, the render also carries the assistant's harness, absent when unrecognized. Without a topic, `alignfirst assistant guide` prints the entry guide, `playbook/entry.md`, which routes the session to its entry topic. `alignfirst assistant guide project` prints the projects guide on both platforms. They are the only `openclaw` renders without a surface. `code` without `--channel` renders the `app` surface, for operators who validate profiles outside any session. `--channel` alone prints the surface's playbook. The entry topics, `working-session`, `channel-handling` and `dispatcher`, print the playbook first. The topics are keyed by context: `thread` (Slack and Discord), `app`, `codingAgent`. `servedPlaybookTopics` (`topics.ts`) gives the topics of a render. It serves `dispatcher` under `codingAgent` only, to every session except a non-interactive assistant started without `--dispatcher`. Elsewhere `dispatcher` is an unknown topic, and the topic list of the error leaves it out. `{{GUIDE}}` renders as `<form> assistant guide --channel <surface>` or `<form> assistant guide`, so every later guide call keeps the surface. `{{BACKGROUND_COMMAND_JSON}}` renders the JSON string of a quiet background `<form> code new`, and `{{PROJECTS_ROOT}}` the `project.root` setting as written.

The entry guide ends with a global section, built from `<home>/.alignfirst/ASSISTANTS.md`, where `<home>` is the home of the invocation. The path is fixed. No other render carries the section, `guide code` and the entry topics included:

| Platform | File has content | File is absent or blank |
| --- | --- | --- |
| `codingAgent` | Section with the block | Section without the block |
| `openclaw` | Section with the block, naming the operator as the only writer | No section |

The block is `<assistant-instructions scope="global" file="…">`, with the file's absolute path. The content is inserted verbatim, trailing whitespace trimmed, outside block and placeholder rendering: a `{{CMD}}` written by the user stays literal. A file holding only whitespace counts as blank. A read error other than a missing file fails `alignfirst assistant guide` with `Cannot read <path>: <reason>` and exit code 1.

`resolveAssistantHarness` reads the caller environment at each invocation, in this order:

1. `ALIGNFIRST_ASSISTANT_HARNESS`, then the former `ALIGNDEV_ASSISTANT_HARNESS` when the new one is unset or empty: `openclaw`, `claude`, `codex`, `pi`, `agy` or `grok`. Any other nonempty value fails and names the variable read.
2. The single detected coding agent. Several detected agents leave the harness unrecognized.
3. `OPENCLAW_SHELL=exec`: `openclaw`.
4. Otherwise, the harness is unrecognized.

Detection precedes `OPENCLAW_SHELL` because an agent that `alignfirst code` launches from OpenClaw inherits that variable, which OpenClaw's own CLI relies on. The agent environment keeps `OPENCLAW_SHELL` and drops both harness variables, so an explicit harness applies to one invocation. An operator shell outside OpenClaw sets the variable to render the OpenClaw guides.

Variants sit in blocks, each marker alone on its line. A block names a fact, and a line is kept when every block around it holds:

- A platform block, `{{#oc}}` or `{{#codingAgent}}`, sits at the top level.
- A surface block, `{{#ocSlack}}`, `{{#ocDiscord}}` or `{{#ocApp}}`, and `{{#ocThread}}` never sit inside a `{{#codingAgent}}` block.
- A harness block, `{{#claude}}`, `{{#codex}}`, `{{#pi}}`, `{{#agy}}` or `{{#grok}}`, sits inside a `{{#codingAgent}}` block, never inside another harness block. It holds for the assistant's harness; every harness block holds when the harness is unrecognized.
- `{{#conversation}}`, `{{#interactive}}` and `{{#nonInteractive}}` sit anywhere.

`ocThread` and `conversation` are derived: `ocThread` holds on Slack and Discord, `conversation` on `app` and under `codingAgent`. `sessionFactsOf` derives the two session facts from the environment, under `codingAgent` only:

- `nonInteractive` holds with `ALIGNFIRST_ASSISTANT_ID` set, for an assistant that `assistant new` started. `interactive` holds otherwise, always under `openclaw`. A `{{#nonInteractive}}` block gives a local instruction wherever the non-interactive reader must act differently; ["Non-interactive prose"](openclaw-assistant/writing-instructions-for-openclaw.md#non-interactive-prose) gives the rules of these blocks.
- `dispatcher` holds for a non-interactive run with `ALIGNFIRST_DISPATCHER=1`. The role has no block. It serves the `dispatcher` topic, and it sets `{{ENTRY_TOPIC}}`, a placeholder of the entry guide alone: the entry topic that a non-interactive run is sent to, `dispatcher` or `working-session`.

`test/assistant/guide-renders-suite.ts` checks both kinds of assistant and the dispatcher route. Nothing tells the role of an interactive session: its entry guide prints both routes (see [The Role of a Session](#the-role-of-a-session)). The `watch --guide` render shares the renderer without the session facts.

Playbook-topic rendering reads no project report and performs no guide-file discovery. It requires `project.root`, the value of `{{PROJECTS_ROOT}}`, for every topic under `openclaw` and for `project-lifecycle` alone under `codingAgent`. Every platform asks the assistant to run `alignfirst assistant context` once per project and per session, from the session workplace or from PROJECT_PATH, and again from the settled workplace when it differs. A `codingAgent` session started in a repository that is not the project of its task also runs it from that repository, once per session. AlignFirst prints project guidance, an `# Assistant Settings` section, a `# Dispatcher Settings` section, then the project's assistant guide in an `<assistant-instructions scope="project">` block carrying its absolute path. The guide is the optional `ASSISTANTS.md`; a missing or blank guide leaves the guidance alone. Editing uses `locations.assistantInstructionsFile` from `alignfirst config --json` in the selected worktree; it always names the file to read, edit or create. Assistant instructions and coding-agent context remain distinct. The `code` topic still reads the report in the actual cwd for independent project profile selection.

The `# Assistant Settings` section always prints one line, `Work without a ticket: <instruction>`. The label is fixed: Step 1 of the `change` guide cites it. `resolveAssistantSettings` gives the mode of `assistant.newTicket`, `ask` by default, and each mode has its instruction. `alignfirst context` and `alignfirst conventions` do not print the section.

| Mode | Instruction |
| --- | --- |
| `ask` | `ask the user for the ticket ID. With access to the tracker, offer to create the ticket there.` |
| `tracker` | `create the ticket in the tracker. Without access to the tracker, ask the user for the ticket ID.` |
| `side` | `reserve a side ticket.` |

The dispatcher settings section always prints, so every assistant meets it; only a dispatcher uses it, from its start place. `resolveDispatcherSettings` gives its values. With a `dispatcher` section in the configuration, it holds four lines with fixed labels, then the instructions for the dispatcher. A line break in a value prints as a space:

```text
QUESTION_CHANNEL: <dispatcher.questionChannel, or "none.">
TICKET_PROJECT: <dispatcher.ticketProject, or "none.">
SPEC_REQUEST: <dispatcher.specRequest>
SPEC_READY: <dispatcher.specReady>

Instructions for the dispatcher:

- Run at most <n> assistants in parallel.
- <the merge instruction>
```

`dispatcherInstructions` writes the instructions. The first one is absent without `maxParallelAssistants`, which sets no limit, and reads `1 assistant` with a limit of 1. The merge instruction is `Do not merge a PR/MR yourself, unless the user asks you to.`, or `Merge a finished PR/MR yourself when it raises no orange flag.` with `autoMerge: true`.

Without the section, `resolveDispatcherSettings` returns nothing, and the settings section holds one short line: `Dispatcher: not configured. You can't dispatch tickets.` The setup instructions stay where a dispatcher is started: the refusal of `new --dispatcher` and the dispatcher guide. The dispatcher guide names the four values after the labels of their lines, and the instructions after their heading.

### Delegated Agents

`code new` and `code resume` set `ALIGNFIRST_DELEGATED_AGENT=1` in the required layer of the child environment, which a profile's `unset` or `env` cannot change. Under that variable, `main` refuses `code`, `assistant guide`, `assistant new` and `assistant resume` before parsing their arguments (`assertNotDelegatedAgent`), with exit code 1. `assistant context`, `assistant status`, `assistant tree`, `project`, `watch` and every other command stay available. Delegated agents run the test suites, so every test helper and script that spawns the built CLI removes the variable from the child environment.

## Settings

`src/settings.ts` loads `~/.alignfirst/settings.json` once per invocation (`settingsOf`), and only for a command that needs it. Before that, every command checks that the file parses (see [Invalid File](#invalid-file)). The readers are the pin check, `sync` and the archive, real dev starts that inherit the machine duration default, the assistant commands, `doctor` and the `setup status` report. The document holds `cliVersion`, `autoUpdate`, `preferInstalled`, `code`, `devServer`, `project.root` and `sync`. Every key is optional, and an absent file is an empty document.

The release resolution reads `cliVersion`, `autoUpdate` and `preferInstalled` before the release that runs the command is known (see [CLI Installation](cli-installation.md)). It uses `peekReleaseSettings`, a quiet reader: an invalid value counts as absent, and the release that runs the command prints the warnings, once.

`install` and `uninstall` are the only writers, through `updateSettingsFile` (`src/settings-write.ts`). `install` sets `autoUpdate` and `preferInstalled` to `true` when they are absent; `uninstall` removes `preferInstalled`. The write keeps the other keys and their order, goes through a temporary file and a rename, and fails on a file that is not a JSON object.

### Invalid File

A file that cannot be read, is not valid JSON or holds no object blocks the CLI. `main` calls `assertSettingsFilesValid` before the pin check, and every command fails with `Error: invalid settings file <path>: <reason>` and exit code 1. The check only parses, so a command that reads no settings still prints no property warning.

Read-only commands skip the check, to diagnose and repair the file: `--help`, `--version`, `doctor`, `config`, `setup guide`, also as bare `setup`, and `setup status`. `code status`, `assistant status` and `assistant tree` skip it too, so an assistant can watch its running agents and the assistants it started during a repair. `code status` and `assistant status` also skip the pin check. So does the help of every command: `--help` or `-h` before any `--` terminator. Without a parsable file, `code --help` prints its usage and the diagnostic instead of the profile-dependent part. `doctor` reports the file in its `Settings` section, and the `setup status` report in its `Assistant` item. A loader that meets the file records the diagnostic in `invalidFile`, without a warning.

The old settings file follows the same rule while it is in use. A `settings.json` that does not parse counts as defining `code` and `project`, so the old file never replaces it.

### Valid or Warning

A load validates the whole document, whatever the command. An invalid property of a parsable file never fails the load:

- It is ignored with one warning, `Warning: ignoring invalid setting <field> in <path>: <reason>`, and recorded in `ignored`. The other properties apply.
- Only the smallest invalid part is ignored: a key (`cliVersion`, `autoUpdate`, `preferInstalled`, `devServer.defaultMaxDurationMinutes`, `project.root`, `sync.archiveDays`, `sync.retryMs`, `code.fallbackProfile`); a profile, whole, when one of its properties is invalid or a load-time check fails; a section or map that is not an object (`code`, `code.profiles`, `devServer`, `project`, `sync`).

A command that needs an ignored value fails with `Error: invalid setting <field> in <path>: <reason>` and exit code 1. It never falls back to a default or to another value (`assertSettingValid`, `assertSectionValid`):

- A selection that names an ignored profile fails, whatever its origin: `--profile`, the project registry selection, a recorded profile, a `defaultAgentProfile` or `code.fallbackProfile`.
- An automatic selection fails while `code`, `code.profiles` or any profile is ignored: the ignored profile could be the one to select, and the launch must not reach another account.
- `assistant guide`, where it needs `project.root`, and `project` without `--root` fail on an ignored `project.root`.
- `plans auto-archive` fails on an ignored `sync.archiveDays`. `sync` fails on it when it archives, and on an ignored `sync.retryMs` in Git-backed mode.
- A real dev start fails on an ignored `devServer.defaultMaxDurationMinutes` when the project manifest omits `devServer.maxDurationMinutes`.

An invalid `cliVersion` fails nothing: the pin check runs as without a machine pin.

Unknown keys at the root, in each section, in each profile and in each quota object warn on stderr. Retired keys warn with a migration hint and supply no legacy semantics: `platform`, `portRange`, a root `projectsRoot` (`Rename it to project.root.`), `code.profile`, a profile's `agent` beside `harness`, direct launch fields and `code.defaultProfiles`. One exception: `mapLegacyAgent` reads a profile's `agent` without `harness` as `harness`, in memory, with a deprecation warning. Warnings include escaped property paths with dynamic map names redacted, never values. A load never rewrites the file.

### Checks

`codingProfileProblem` (`src/code/code-settings.ts`) runs the load-time checks of each coding profile, disabled ones included: environment overlaps, `configDir` conflicts, model families and patterns, `defaultEffort` against the accepted levels, and the quota source. `resolveCodeConfig` runs the checks that need every profile or the resolved harness: the references of enabled profiles (`defaultAgentProfile`, `code.fallbackProfile`), at most one `default: true` per harness, one enabled `openclaw` profile, and the selected model default. They fail with `Error: invalid settings <path>: <detail>`, even with a valid named selection. False and omitted `default` are equivalent. A disabled profile is absent for selection.

`code status`, the help of `code status` and `code models`, `project … --root` and `assistant guide project` read no settings, so an invalid property never blocks them. Historical blank or missing profiles read as null and are not rewritten merely to add a field.

### The Old Settings File

`~/.alignfirst/aligndev.settings.json` serves `code`, `project`, `assistant guide`, `doctor` and the `setup status` report while `settings.json` defines neither `code` nor `project`. A key counts as defined when it is present, valid or not. A `settings.json` that does not parse defines both. The old file's `code` section is taken as is, and its `projectsRoot` as `project.root`. Its `cliVersion` pinned `aligndev` and is ignored without validation. The old file follows the valid-or-warning rule under its former shape. `assistantSettingsOf` prints one deprecation warning per invocation; `loadAssistantSettings`, the reader of `doctor` and the `setup status` report, prints none. The two files are never merged.

## Running the Agent

`alignfirst code` runs the agent as a direct **foreground** child until it exits. It writes the transcript to a durable per-run file and, unless `--quiet` is given, streams it to stdout. Quiet mode keeps the initial `Session file:` line, new child `Session ID:` and failure diagnostics. The CLI never backgrounds or detaches itself. The assistant's harness backgrounds it, and every assistant reads the finished run with `alignfirst code status <selector> --result`.

- Under OpenClaw, the assistant runs it through `exec` with `background: true` and `timeoutSeconds: 0`, and chains `openclaw system event --mode now --session-key <key>` onto the command.
- A Claude Code assistant launches with `run_in_background` and an explicit `timeout` set to the maximum stated by its Bash tool. Claude Code wakes the assistant on exit.
- A Codex assistant retains its established background facility; where no completion bridge is configured, they use the next-user-turn status fallback. Claude Code/Codex retain their sandbox elevation.
- An Antigravity assistant runs every `alignfirst` command outside its sandbox (`BypassSandbox: true`) and launches through `run_command` as a background task (`IsDaemon: false`). Antigravity wakes it with a system message when the command exits.
- A Grok Build assistant launches through `run_terminal_command` with `block_until_ms: 0`, retains the session file and reads its result on the completion wake.
- A persistent Pi assistant uses the generic `background` tool to launch an ordinary quoted CLI command with `--quiet` and a unique per-run `--meta`. The guide owns those flags, not the extension. A notice triggers a handle-ownership check, then exact-file or unique-key `status --result` retrieval from the original worktree. The assistant's harness and the agent's harness are independent. See [Pi Extensions](pi-extensions.md) for package and native delivery boundaries.

The prompt reaches the agent through stdin. An adapter may wrap it (`formatInput`), as `agy` does with one `user` event line. A new Codex session's prompt opens with a run context. It tells the agent that ending its turn kills its subagents and background commands, so it must wait for them first. The other agents get none: their harness waits for that work and wakes them (see [Background work](#coding-agents)). The effective profile starts with a copy of the caller environment and removes what a package launcher injected: `NODE` when it equals `npm_node_execpath`, verified forced-Bun shim directories from PATH with their matching runtime metadata, every lowercase `npm_*` variable, `INIT_CWD`, and the leading run of PATH entries that end in `node_modules/.bin` or `node-gyp-bin`. Uppercase variables such as `NPM_TOKEN` stay. It then removes its `unset`, then applies literal `env` values and the directory selection (set a resolved string or remove the native variable for null), strips every harness's session identity and the three role variables (`ALIGNFIRST_DELEGATED_AGENT`, `ALIGNFIRST_ASSISTANT_ID`, `ALIGNFIRST_DISPATCHER`), then applies the required values: the adapter's, and the role variables of the run (see [Environment](#environment)). `buildAgentEnv` owns this order; Claude's background-wait ceiling always wins. Ordinary Bun installations and explicit profile PATH overrides remain intact. This external-process baseline also applies to explicit quota sources. The finalized `CodeConfig.childEnv` reaches model discovery, adapter state, spawn and Codex rollout lookup. Caller environments are immutable; run metadata contains no environment snapshot.

`HARNESS_ENVIRONMENTS` (`src/code/harness-environment.ts`) lists each coding agent's markers, its session ID variable (see [Caller Identity](#caller-identity)) and the other session variables it gives the commands it runs. Stripping removes every name of every harness, whatever the value, and both assistant harness variables. Harness session variables go because the child starts its own session of its harness, with its own identity. `AI_AGENT` therefore always goes: it names the agent that runs the command. The Claude Code row is a bounded set, so user settings such as `CLAUDE_CODE_USE_BEDROCK` stay. Some variables pass through on purpose:

- `TRACEPARENT` and `TRACESTATE` nest the child's trace under the assistant's tool call that launched it.
- Host-app identity variables, such as Paseo's `PASEO_AGENT_ID`, `PASEO_WORKSPACE_ID` and `PASEO_AGENT_CWD`, stay because the child gets no identity in the host app: it acts there as the assistant's hands. Under Paseo, `paseo run` from the child runs in the assistant's workspace, `paseo send` is signed as the assistant, and `schedule --target self` reaches the assistant, which outlives the child.
- `OPENCLAW_SHELL` stays, as described above.

A profile's `unset` removes any of them. `GROK_AGENT` is stripped even from profile overrides, so it cannot select a Grok agent definition.

A run without `RunConfig.sessionFilePath` keeps no transcript and seals nothing, at completion or on termination. Its only caller is the judge of a command watch, through `runOneShot` (`src/code/one-shot.ts`): see [The Judge](watch-architecture.md#the-judge).

### Session File

The session file is the durable handoff of a run. Its frontmatter holds `role` and the keys of an assistant run (see [Session File of an Assistant](#session-file-of-an-assistant)), `profile` (named selection or null), `agent`, the user-facing `model`, the `effort` (null for the native default; an absent key reads as null), `sessionId`, `status` (`running`, then `succeeded` or `failed`) and an optional `exitReason` (`completed`, `error`, `terminated`, `auth_required` or `wake_cap`); a `---- Result ----` block closes it. The block lists every completed response oldest first, separated by `---- Later result ----`. Each non-empty Claude `result` and each Pi assistant message ending with `stop` count as a response. Antigravity and Grok Build report one response for the entire run. Earlier responses also precede failure or termination text. The completion turn reads it with `alignfirst code status --result`. A response containing `---- Result ----` on its own line can be truncated by status because the legacy format also uses that line as its boundary. Fixing this ambiguity requires unambiguous payload framing with legacy-file support; it remains a follow-up limitation. String metadata containing control characters is JSON-quoted on one physical line, preserving embedded newlines in exact profile/model names through completion and resume.

Each new record carries `machineId`, a random UUID read from `~/.alignfirst/machine-id`, created on first use by writing a temporary file and hard-linking it into place. Concurrent creators read the winning id. An empty or unreadable file is an error; older records read as `machineId: null`.

Session files live under the project's `_sessions` location, read from the configuration report: `<ticket>/_sessions/`, or `_sessions/` without a ticket. That location is below the project's `.plans/`, unless a companion directory holds a separate tree. Every new file goes to `_sessions/`, including the file of a resume whose earlier session lies in a former `_aligndev/` directory. See [Former Names](#former-names).

A run is written as `<stamp>.running.md` and renamed to `<stamp>.md` in its own directory when it ends, by completion or by sealing. `alignfirst sync` leaves `_sessions/*.running.md` and `_aligndev/*.running.md` out of its snapshots, so a log reaches the work-files repository only once its run has ended. `code status <path>` resolves a retained `.running.md` path to the completed file. Records written before this convention keep their name and their `running` status until their run ends.

The CLI creates a missing companion before launch, independently of permission mode. Claude Code, Codex and Antigravity normal modes add it through `--add-dir`; Grok Build does so only on new sessions. Grok refuses the addition when all session folders share the same immediate parent. AlignFirst checks this before reserving a ticket or writing a new Grok session record. A Grok resume keeps the original folders, so a companion added later is unavailable to that session. Pi uses ordinary OS access. When some AlignFirst files live in the companion, a new session's prompt starts with `alignfirst context`. See [Companion Directories](companion-directories.md).

`status` accepts exactly one file, `--ticket`, `--no-ticket`, or `--meta` selector. Scope/key selectors choose the newest matching active run, so asynchronous callers use a unique key per run and retain the resolved exact path. `status --result` adds the terminal Result block when present, without transcript output; running runs show metadata only. It has no numeric final-text cap. `readCompletion` currently reads the whole file into memory. A successful status query exits `0` even when the run failed; launch/run exits are `0` for success, `1` for ordinary failure and `2` for authentication.

### Termination and Status

On POSIX, the agent runs in its own process group, so terminal signals reach only the CLI. Pi's headless mode handles `SIGTERM` but not `SIGINT`: a Ctrl+C delivered to Pi would kill it before its extensions stop their background jobs.

On `SIGINT`, `SIGTERM` or `SIGHUP`, the CLI sends `SIGTERM` to the agent. The grace of ten seconds exceeds the shutdown of a Pi agent, whose extensions stop their jobs within five seconds and then reap them. Claude and Pi shut down on `SIGTERM`; `codex exec` handles it as Ctrl-C, and on Linux its commands receive a parent-death signal.

Once a termination signal has arrived, the termination handler alone seals the session file (`status: failed`, `exitReason: terminated`), even when the agent then reports success. It waits until the agent's output closes, or until the grace ends. Then it sends `SIGKILL` to the agent's process group, seals the session and exits with `128` plus the first signal's number. The wait keeps the agent's shutdown output in the transcript. Output errors during termination are ignored, so a closed reader or a hung-up terminal cannot interrupt the sealing.

The agent receives a single `SIGTERM` per run, whether a signal or an identity failure requests the stop: Pi exits at once on a second one, before its extensions have stopped their jobs. The CLI ignores a repeated `SIGTERM` or `SIGHUP`, so a supervisor's retry cannot cut Pi's cleanup short. A second Ctrl+C (`SIGINT`) force-quits: the CLI sends `SIGKILL` to the agent's group at once, then seals the session and exits. Pi's background jobs run in their own process groups and survive a force quit. On Ctrl+C, the CLI prints the grace and how to force quit.

A process group ID can be reused once its last member exits. The CLI kills the agent's group when the agent exits during a stop, and never signals the group of an agent that exited before. A process the agent left in its group therefore survives a Ctrl+C that arrives after the agent's exit.

Ctrl+Z suspends only the CLI. The agent keeps working until its output pipe fills.

The assistant's harness owns attached process-tree supervision. A `SIGKILL` of the CLI leaves the detached agent running until a write to its closed output pipe fails. This does not promise crash-proof descendant cleanup.

Abrupt host loss, a crash or `SIGKILL` can leave a stale `running` status. Status queries and launch scans seal a record as `terminated` only when its `machineId` matches this installation and its process is conclusively gone: probing the pid returns `ESRCH`, or the pid exists and its readable Linux start time differs from the recorded one. Status prints `machineId` after `pid`.

Foreign and legacy records stay untouched, as do records with no pid or an inconclusive process probe (`EPERM`, or a live pid with no recorded or readable current start time). Running records still block applicable launches. Guard errors name their path; foreign and legacy records must be checked on their machine, or have their `status` set by hand once the run has ended.

The `contextTokens` line reports what the run left in the agent's context window; a resumed session keeps growing. For Antigravity, it sums `input_tokens`, `cache_read_tokens` and `output_tokens` of the latest completed `agent_response` step, since `result.usage` is cumulative over the conversation. Grok Build reports only cumulative usage. Its `contextTokens` stays blank, with an explanation in `contextTokensError`, so plan routing starts a fresh session after a Grok spec.

### Authentication

When the agent's login on the host is missing or expired, `alignfirst code` detects the failure in the agent's stream, seals the session file with `exitReason: auth_required`, and exits `2`. `renderAuthenticationFailure` (`src/code/login.ts`) writes one text as the Result block and as the stderr diagnostic: an OpenClaw assistant reads the Result block only, through `status --result`. The agent's own error follows it in the Result block, under a label line: provider output may hold a credential, so it stays out of the diagnostic. The guide tells the assistant to relay the text without that error, and to retry only once the agent is authenticated.

The text names the profile and gives its login command: `cd` to the run's directory, then the native CLI under `env`, followed by the harness's own step, such as `/login` for Claude Code. `env` reproduces what selects the account:

- the profile's `unset` and the names of its `env`;
- the native directory variable as the agent ran with it, set or removed: another shell may hold a different one.

For Grok Build, `grok login` completes sign-in without a second step. The adapter recognizes `Not signed in` at the start of a result error entry or stderr line, with or without `Error:` followed by a space.

Three values are printed, all directory paths: a `configDir` string, the native directory variable inherited from the assistant's session, and the inherited HOME, which identifies the agent's OS user. A profile `env` value is never printed, whatever its name: its place holds a `${OMITTED:?…}` expansion, which the shell refuses until the value from the settings file replaces it. The rest of the inherited environment is never listed. These paths reach the work-files repository with the session file. The command targets bash or zsh. Values are shell-quoted; a control character is written as its UTF-8 bytes in ANSI-C quoting, which decodes under any locale.

Help prints the same command through `renderLoginInstructions`, for the directory it runs from. `describeNativeStorage` gives help and the other failures their storage-origin labels, with no environment value: string `configDir`, explicit unset by `configDir: null` with native defaults, profile environment override, inherited variable or profile removal, including HOME/USERPROFILE context.

### Tickets

A new protocol session needs a ticket. `--no-ticket` reserves the next side ticket, as `alignfirst ticket --side` does. `--catchup` loads the ticket's history, as `alignfirst ticket --catchup` does, before the protocol and message. A protocol run is refused while another protocol run is active in the same worktree or on the same ticket, since `alignfirst ticket --next` reserves no work-file prefix. Runs without a protocol neither block nor are blocked.

## Coding Agents

Five adapters (`claude-agent.ts`, `codex-agent.ts`, `pi-agent.ts`, `agy-agent.ts`, `grok-agent.ts`) build CLI arguments, parse streams and recognize authentication failures. Grok Build runs `grok -p --verbatim --output-format streaming-messages-json`. The prompt goes to the model as text, even if it starts with a native slash command. The Grok adapter shares Claude's message rendering in `message-stream.ts`: text and tool exchanges reach the transcript, while thinking blocks do not. Only Grok's final `result` supplies the completed response, since its message events may repeat turn text. Antigravity runs one turn per process in its stream form (`--input-format stream-json --output-format stream-json`) and resumes from any directory. Pi runs in RPC mode (`pi --mode rpc`, verified on Pi 1.9.0), preserves its native conversation for resume, and requires that resume use the recorded directory. Its adapter defines the runner's `drive` hook, so stdin stays open: the adapter sends `get_state`, reads the session ID from its response, then sends the prompt. Pi reads stdin only after its extensions' startup handlers, so a dialog before that response cannot be answered: the adapter fails the run, and the runner stops Pi as for a missing identity. The other adapters define no `drive`; the runner writes their prompt and closes stdin. The Pi adapter sets `PI_JOBS_HARNESS=1` and runs the [harness loop](pi-extensions.md#harness-protocol): with `@alignfirst/pi-jobs` loaded, Pi keeps running while its background jobs run. Each wake turn adds a transcript line. An agent run has ten, and the tenth asks for a wrap-up; an assistant run has no cap. The adapter then closes stdin, and Pi's shutdown stops the jobs still running. A successful run that still held work after the wrap-up records `exitReason: wake_cap`, with status `succeeded` and exit code `0`. Without the extension, the run ends at its first settlement. The extension is not an adapter dependency.

- **Permissions:** normal runs use Claude's `--permission-mode auto`, Codex's `--sandbox workspace-write` or Antigravity's auto mode, which no flag selects. The profile's `skipPermissions` selects their bypass flags. Grok Build uses `--permission-mode auto` or `--always-approve` for bypass, without a sandbox profile. Antigravity's sandbox hides the main checkout of a linked worktree, and with it the repository that `git` needs. A normal Antigravity run from a linked worktree therefore adds the git common directory through `--add-dir`, when `git rev-parse --git-common-dir` differs from `--git-dir`. Antigravity starts its shell in the workspace directory that sorts first by path, which an added directory can be: with any `--add-dir`, the adapter opens the prompt with the working directory to run commands in. Pi uses ordinary OS permissions and saved project trust, without forced approval; that setting has no effect on Pi.
- **Folder trust:** Grok Build uses saved native trust. From the main checkout, `grok inspect` reports it and `grok --trust` grants it; `/hooks-trust` also grants it in a session. That trust covers the checkout's linked Git worktrees, not arbitrary subdirectories of a trusted parent. An untrusted run skips `AGENTS.md`, project skills, project hooks and project MCP servers. AlignFirst neither checks nor grants trust at launch.
- **Models:** Each profile has built-in aliases, from the biggest model to the smallest. Claude's `fable`, `opus`, `sonnet`, `haiku` pass unchanged. Codex's `astra`, `sol`, `terra`, `luna` map to `gpt-{latest}-<alias>`, and Antigravity's `carbon`, `neon`, `hydrogen` to `gemini-{latest}-<alias>`. Grok Build's sole alias, `grok`, maps to `grok-{latest}`. Other catalog IDs, such as Composer, are available via profile `models` or `modelAliases`. A Pi profile has the aliases of its `modelFamilies`, which maps a family (`gpt`, `claude` or `gemini`) to the text placed before the family's pattern: a Pi provider, with an optional gateway prefix. The `gemini` family adds `flash`, which Antigravity does not serve. A nonempty profile `models` replaces the accepted names. Otherwise a profile accepts its built-in aliases plus its `modelAliases` names, in that order. The `code` guide shows the list as biggest first. A Pi profile that declares nothing accepts no model and runs Pi's own default. A chosen name is validated against the accepted names, expanded once through `modelAliases` (`expandModelAlias`), replaced with its pattern when the result is a built-in alias (`expandBuiltInAlias`), then passed to the executable resolver. Without `--model`, new sessions use profile `defaultModel`, else the child's default; resumes retain and validate the latest recorded model, ignoring new-session defaults. A disallowed retained name requires `--model`; null retains the native conversation default. Current alias mappings apply to retained names. The file records the chosen name, or `null` for the child's default.
- **Model patterns:** A selector that holds `{latest}` is a pattern. The placeholder stands for a version: a major number, optionally followed by `.` or `-` and a minor number, each of one to three digits. The executable resolver matches a pattern against the whole text of each selector of the harness catalog and returns the selector with the newest version. It fails when several selectors share that version. A pattern matches an Antigravity id with or without its effort ending, and both select the id without it. The catalog comes from the remembered model list while it is fresh; see [Model Lists](#model-lists). A selector without `{latest}` passes unchanged, without a catalog call. So does every Claude selector: settings validation keeps `{latest}` out of `claude` profiles.
- **Catalog commands:** The catalog selectors are Codex's slugs through `codex debug models --bundled`, Pi's `provider/id` through the `get_available_models` command of `pi --mode rpc --no-session`, Antigravity's ids through `agy models`, and Grok Build's marked rows after `Available models:` through `grok models`. Pi's RPC stdout carries only protocol records, so extension output cannot alter the catalog. The CLI closes Pi's stdin after the LF-terminated response. Pi reads stdin only after its extensions' startup handlers, so an extension dialog before the response cannot be answered. Unless the dialog's own timeout expires before the deadline, the CLI stops Pi at once and reports a fixed error that suggests pinning the model. Dialogs after the response are ignored. Every catalog command has a 30-second deadline and an 8 MiB output limit in bytes. On failure, the CLI stops buffering, closes stdin, sends `SIGTERM`, then `SIGKILL` after 5 seconds, and reports the failure once the process has exited. It then closes the output pipes, which a descendant can still hold. A catalog that reports a missing sign-in ends the launch with `auth_required` and the login instructions, without the catalog's output, unless a remembered list resolves the pattern. Pi reports it as an empty model list, Antigravity as its sign-in error, and Grok Build as `You are not authenticated.` even on exit `0`.
- **Effort:** `resolveEfforts(harness, efforts)` in `efforts.ts` returns a profile's accepted levels: its nonempty `efforts`, else the built-in levels of its harness. The adapters pass the level unchanged: Claude `--effort <level>`, Codex `-c model_reasoning_effort="<level>"` (a TOML string, before `resume`), Pi `--thinking <level>` (it overrides a thinking suffix of `--model`), Antigravity and Grok Build `--effort <level>`. Grok accepts `none`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`. It warns and ignores a level the model lacks. Selection follows the model: `--effort`, else for a new session the profile's `defaultEffort`, else none. A resume retains and validates the latest recorded effort; a level the profile no longer accepts requires `--effort`, and null stays null. Claude and Codex apply the level to one invocation, so every run passes the effective effort. No level is checked against the model.
- **Background work:** after the agent's turn, `claude -p` waits for its background subagents and commands, then wakes it for another turn. By default, it kills that work after 10 minutes of idle waiting; Claude runs set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` to wait until it ends. Each turn closes with its own `result` event, and the session file keeps every completed response. Antigravity also waits for a non-daemon background command or a subagent and wakes the agent, but closes the run with a single `result`. Grok Build also waits and wakes, with one `result` that joins all turns. Its `--background-wait-timeout 31536000` raises the idle limit from ten minutes to a year. Pi's harness keeps Pi running while its jobs run (see [Pi Extensions](pi-extensions.md#harness-protocol)). `codex exec` exits when its turn ends, which stops its subagents and background commands.
- **Resume:** the report and latest relevant session record are read before profile resolution. The same latest record supplies profile, native agent, model, effort, ticket and cwd decisions. Same-agent and active-run guards precede ticket/session-directory side effects and catalog subprocesses. Claude, Codex, Antigravity and Grok Build track expected native IDs from `RunConfig.resume`. On a protocol identity failure the runner stops the child at once: `SIGTERM`, then `SIGKILL` after the termination grace. Grok ignores blank IDs so a failed start can report its actual error, but a nonblank mismatch fails permanently and success requires an ID. An unknown Grok `--resume` ID fails without starting a replacement conversation. For Antigravity, an unknown `--conversation` starts a new conversation, whose different ID arrives at `init`, before the model is called: the prompt never executes. Pi checks the session ID that `get_state` returns, and keeps its real-cwd guard. No account fallback or replacement conversation is accepted. Agentless legacy sessions remain readable but need a new session.
- **Selection:** `resolveCodeConfig(settings, env, { project, explicit, recorded, assistant })` returns the effective `profile`, harness, normalized launch settings, retained typed quota settings and finalized `childEnv`. It resolves the assistant's harness, validates the references, then selects for new sessions, help, `guide code` and quota: `--profile` → project registry selection → on resume, the latest recorded named profile → the assistant's profile. The assistant's profile applies its `defaultAgentProfile`, followed once, or itself. Without an assistant's profile, a coding-agent harness uses its built-in defaults, and an `openclaw` or unrecognized harness uses `code.fallbackProfile`. Without that key, the error names the remedies; with one enabled coding-agent profile, it prints the line to add. A named reference never falls through: a missing, disabled, `openclaw` or ignored target fails and names its origin. No inheritance or profile merging occurs. A per-agent flag never chooses the harness. An assistant run selects otherwise; see [Profile and Harness](#profile-and-harness).
- **The assistant's profile:** under `openclaw`, the enabled `openclaw` profile. It describes an assistant and launches nothing: it accepts `harness`, a required `defaultAgentProfile` and `disabled`. Under a coding agent, the enabled profiles of that harness whose `configDir` is compatible with the session's native directory variable, read from the caller environment: null an unset variable, a path the same directory after normalization. A variable set to the native default path does not match null. Profiles with an omitted `configDir` match anything and are candidates only without such an exact match. Among several candidates, the one flagged `default: true` wins; without a flag, the launch fails and lists them.
- **Detection:** `HARNESS_ENVIRONMENTS` is the single source of markers and session variables. Claude uses `CLAUDECODE=1`, Codex `CODEX_THREAD_ID`, Pi `PI_CODING_AGENT=true` or `AI_AGENT=pi`, Antigravity `ANTIGRAVITY_AGENT=1`, and Grok Build `GROK_AGENT=1`. Both Pi markers count as one harness. Several detected harnesses leave the assistant's harness unrecognized, so only a named profile applies, `code.fallbackProfile` included. Native directory variables map through `CONFIG_DIRECTORY_VARIABLES` in `src/code/harness-environment.ts`; `agy` has none. Environment/path validation rejects NUL, invalid names, overlapping env/unset and config-directory conflicts.
- **Directory selection:** coding profiles and enabled quota sources accept `configDir?: string | null`. Omitted/undefined inherits the caller's native variable unless `env` or `unset` changes it; otherwise native defaults apply. Strings normalize against the settings directory and supplied home, then set `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR` or `GROK_HOME`. `GROK_HOME` holds configuration, credentials and sessions; its native default is `~/.grok`. An `agy` profile or quota source rejects `configDir`: Antigravity keeps one store under `~/.gemini` and one account per OS user. Every enabled `agy` profile therefore describes an Antigravity session, through the omitted-`configDir` path. Null remains explicit in loaded/resolved settings and removes only the corresponding variable through the shared environment-construction helper. Both null and strings conflict with that variable in `env`/`unset`. Caller environments and stored `unset` arrays remain unchanged; other path fields stay string-only.
- **Discovery isolation:** `main()` creates one memory, one executable resolver and one `ModelLists` per invocation, and closes the memory at the end. Within the process, catalog caching is scoped by effective environment identity and harness, so repeated programmatic invocations cannot reuse a different profile's installation/PATH. Catalog and injected executable-resolver failures produce fixed diagnostics without native stderr or arbitrary error text, including in the durable completion result. Codex occupancy still requires rollout cumulative totals to match stream totals; lookup uses the selected native environment rather than ambient `CODEX_HOME`. If that environment supplies neither `CODEX_HOME`, `HOME` nor `USERPROFILE`, context is reported unavailable instead of searching the caller's native store.
- **Quota boundary:** `resolveQuotaConfig(code, callerEnv)` returns disabled `source: "none"` or a native `claude`, `codex`, `agy` or `grok` source with a finalized environment. Omitted native quota uses `childEnv`; Pi needs an explicit source. An explicit source starts from the original caller environment and applies only quota overrides, its own omitted/null/string directory selection and identity stripping. Coding and explicit-quota resets are isolated; omitted native quota inherits the finalized coding reset. Disabled quota accepts no other recognized fields, including `configDir: null`. It never copies Pi credentials or infers an account from a model. `QuotaReader(source, { cwd, env })` executes only native protocols; CLI presentation handles profile/source labels and disabled/unsupported diagnostics. Reports belong to that CLI's account, without verified pairing to the coding account.

Ordinary developer guidance omits `configDir`; null is a deliberate native-default reset and custom strings remain valid. A string naming the default path still sets the variable. On macOS, setting Claude's default path can select different Keychain credentials from leaving `CLAUDE_CONFIG_DIR` unset. No path comparison, credential copying or account fallback is used. Confirm the intended mode before changing existing selections; a reset leaves HOME, PATH and API-key precedence intact.

OpenClaw deployment inventory instead requires null or a string for every enabled coding profile and enabled explicit quota source. It rejects Antigravity and Grok Build profiles and quota sources. It also requires one enabled `openclaw` profile whose `defaultAgentProfile` names a provisioned coding profile. Null resolves to the service home's native default path for filesystem inventory, whose `configDir` output remains an absolute string. Native invocations read selection mode from the named profile/quota settings and unset the variable for null or set the resolved value for a string. Filesystem deduplication cannot collapse these invocation modes. Upgrade the CLI, inventory/policy helpers, settings and runbooks together through controlled maintenance; existing strings are not converted automatically.

### Native Quota Processes

Claude uses the native `/usage` print command and extracts limits before local insights. Its privacy translation operates on a copy of the effective environment. Antigravity runs `agy -p /usage --output-format json` and reports each bucket of `command.data.groups` as `1 - remaining_fraction` used. Codex initializes `app-server`, sends `initialized`, then reads `account/rateLimits/read`. A present `rateLimitsByLimitId.codex` is authoritative; malformed named data cannot fall back to legacy `rateLimits`. Legacy identity must be absent, null or `codex`. Valid windows survive independently, with finite percentages in 0–100, positive finite durations and valid nonnegative reset timestamps. Duration determines labels regardless of primary/secondary order.

Grok Build runs `grok usage --json`. It accepts `status: "ok"` and finite `usedPercent` in percent units, then reports the plan, period, used percentage and local reset time.

All four protocols use the injectable `QuotaProcessAdapter`. The default process runner caps combined stdout/stderr at 1 MiB and the request at 30 seconds. Completion closes stdin, sends TERM and awaits direct-child/pipe closure. After 250 ms it sends KILL, with a further one-second cleanup bound. Failure to discharge ownership is explicit; exit guards remain until ownership ends. Error output is never echoed into diagnostics. This supervises the attached native child, without importing Pi process-tree packages or promising descendant/crash recovery.

### Historical Profile Selection

`ProfileSelection.recorded` preserves three states. Undefined permits automatic selection. A string takes precedence over the assistant's profile and the fallback, so changed defaults cannot redirect a named resume. `--profile` or the project registry selection may replace a deleted recorded name; automatic selection cannot rescue it.

Null protects historical unnamed conversations. Only `--profile` or the project registry selection replaces it. Otherwise the resolver constructs the built-ins of the assistant's harness, ignoring configured profiles and flags; an `openclaw` or unrecognized harness fails. The new record keeps null, and the original transcript stays byte-identical. The recorded agent does not replace harness resolution; existing same-agent and native-identity guards still apply.

## The Model Memory

The memory is `<home>/.alignfirst/assistant.store.sqlite`, where `<home>` is the home of the invocation. The invocations of the OS account share it. It holds paths and native CLI versions, so it stays local to the machine. Its only content is the model lists.

- **Adapter:** `src/memory/sqlite.ts` is the only module that knows the runtimes. It loads `node:sqlite` (`DatabaseSync`) under Node and `bun:sqlite` (`Database`) under Bun, chosen by `process.versions.bun`, each through a dynamic import. `bun-sqlite.d.ts` declares the Bun surface; no Bun type reaches an exported signature. Under Node 22, the adapter drops the SQLite `ExperimentalWarning` during the import, which runs once per process; other warnings still print. Node has `node:sqlite` without a flag from 22.13, while the package's `engines` is `>=22.11.0`: only the model memory needs it, through `code models` and a model pattern.
- **Connection:** `createMemory` opens the file at the first call, so a command that never reads it creates nothing. Each connection sets `PRAGMA busy_timeout = 5000` and keeps the default journal mode. Every write runs in a `BEGIN IMMEDIATE` transaction and returns the row it wrote, through `RETURNING`. No transaction stays open while a native command runs.
- **Schema:** one ordinary table, `store`, keyed by `realm` and `entry`. A `STRICT` table would reject the type name `TIMESTAMP`. No table or column name is an SQL keyword, reserved or not. `realm` is `global` for a row of the OS account; a later project row takes `project:{project-path}`. `entry` is written as a Redis key: `type:id` pairs, then the attribute. `entryName` escapes `%` and `:` of an id as `%25` and `%3A`. `payload` is JSON whose shape belongs to the attribute. `updated_at` is SQLite's `CURRENT_TIMESTAMP` text, in UTC. A row whose payload or time cannot be parsed reads as absent.
- **Migrations:** `PRAGMA user_version` holds the schema version. Each step runs in its own `BEGIN IMMEDIATE` transaction that reads the version again, so two instances cannot apply it twice. A migration may delete the rows of a rebuildable attribute, such as the model lists with `entry GLOB 'harness:*:models'`.
- **Unavailability:** when opening, migrating, reading or writing fails, or when `user_version` exceeds the known steps, the memory keeps the reason and stays unavailable for the invocation. Reads find nothing, writes do nothing, and the file stays untouched. Only `alignfirst code models` reports it. When `node:sqlite` is missing, the reason states that the model memory needs Node.js 22.13 or later, or Bun.

### Model Lists

`src/code/model-lists.ts` owns the attribute `models`: one row per harness and profile, under `harness:{harness}:profile:{profile}:cwd:{directory}:models`. The built-in profile has no `profile` pair. Pi loads the project extensions, which can add models, from `<cwd>/.pi` only. So a Pi row has a `cwd` pair, the real path of the working directory, when that directory holds `.pi`. The payload holds `cliVersion`, the first line of `<cli> --version` or an empty text on failure; `configDir`, the native directory variable of the agent's environment or null, always null for `agy`, with a relative value resolved against the working directory; and `models`, the native ids as the catalog lists them. Antigravity ids keep their effort ending; the split applies at read time. A launch and `alignfirst code models` build their discovery context with `modelDiscoveryContext`, so both address the same row.

A list is fresh when its `cliVersion` and `configDir` match and its `updated_at` falls on the current local day. A `{latest}` launch reads the version, then resolves from a fresh list. Otherwise the catalog command runs and its list replaces the row. A fresh list that cannot resolve the pattern triggers one catalog command before failing. When the catalog command fails, a stored list of the same directory that resolves the pattern serves, and the row stays unchanged. Otherwise the launch fails with the catalog's error. An unavailable memory runs the catalog command at each launch, without the version command.

`alignfirst code models [--profile <name>] [--refresh]` (`src/code/models-cli.ts`) covers the enabled coding-agent profiles, or the effective built-in profile without any. It reads no project report, its report runs no native command, and its `--help` reads no settings. `--refresh` runs the version and catalog commands of each profile with a pattern, outside the process cache, and shows a changed model with both values. A failing profile keeps its row and writes the launch diagnostic of `describeModelFailure` (`src/code/model-failure.ts`) to stderr; the command then exits 1. So does a pattern without a single match in a refreshed list. A fixed selector is shown as written. With an unavailable memory, `--refresh` exits 1 without any native command. A memory that fails during the command is reported the same way.

## Unified workspaces

`alignfirst workspace` owns creation, adoption, preparation, inventory and cleanup. The assistant has no second lifecycle engine or command aliases. The assistant runs standard preparation directly, in the foreground, and keeps coding delegation separate. It uses the same commands for configured and manifest-free projects. The latter are protocol-ready, with no dependency installation, build, port allocation or service startup.

The host validates effective work files and selected runtime storage before creation. Project runtime requires ignored, untracked `.data/logs/` and `.data/workspace-registry/`, through a single `.data` ignore rule; companion runtime creates no checkout runtime directory or link. Linked worktrees share main's effective project-local plans and usable untracked `.local`; companion plans resolve directly. Tracked `.local` stays branch-local. Failures retain branch/files/identity and print a precise retry command. See [Workspace Architecture](workspace-architecture.md) for runtime state and target-owned cleanup.

`checkEffectivePlans`, the check of `alignfirst plans check`, is the work-files gate of `code`. It refuses project-tracked effective plans through both logical and resolved paths. From a linked worktree, it requires the same real target and `in` as the main worktree. Separate work-files repositories remain supported; an unused tracked project copy does not block companion plans. New/resumed coding launches apply this gate before stale-session reconciliation, ticket/session writes or model discovery. Historical status, help and inventory remain readable. The playbook's work-files runbook calls `alignfirst plans check`.

The `work-files-setup` topic is the sole separately authorized companion preparation recipe, before ticket reservation, request capture or coding effects. Workspace setup never provisions missing plans or changes companion selection. A shared link grants no sandbox access; native coding-agent permissions remain unchanged.

External tools adopt through `alignfirst workspace setup` and run `teardown` before their own deletion. `remove` adds protected Git deletion while retaining branches; stop/purge failures retain retry state. Consultation and no-branch status exceptions create no worktree. Existing installations follow [the clean-break upgrade runbook](upgrading-multi-stack-workspaces.md).

## Project Inventory

The scan starts at `--root`, then `project.root` from the settings, then the working directory. Any directory is a valid root. For each child directory:

- A Git main worktree is a project. The scan does not descend into it.
- A linked worktree is a workspace of its project.
- Any other directory is a group, scanned in turn.

`--max-depth <n>`, a positive integer with a default of 5, applies to `list`, `status`, `doctor`, `ports` and `free-ports`. The root's children are at depth 1. Hidden directories and `node_modules` are skipped silently. The root itself must be readable; a missing or unreadable root fails the scan.

After the walk, `reportDirectory` reads the configuration report of each main-worktree candidate, as `alignfirst config --json <dir>...` does. A report that fails becomes an issue, and its path joins `unreadableProjects`: that project's range is unknown.

`skippedDirectories` lists what the scan left out, with a reason: `outsideWorktree` (a linked worktree whose main worktree is outside the scan), `workFilesRepository` (a repository holding another project's `.plans`), `symlink` (not followed), `unreadable` and `maxDepth` (a group at the depth limit). These entries are informative and never fail `doctor`.

- These are inventory issues: a group with a root `alignfirst.json` or `alignfirst.jsonc` (the group is still scanned), two projects sharing one companion directory, unreadable projects and overlapping project ranges. `alignfirst project doctor` succeeds only without any issue.
- `list` and `status` carry the registry's independent `assistant: { profile } | null` selection alongside companion and location data. Inventory reports it without resolving a launch profile or requiring an available coding agent.
- A project's sole range declaration is `devServer.ports` in its selected merged configuration, including companion-selected recipes.

### Port Claims

Only a main worktree's range counts; a range declared in a linked worktree counts once it reaches the main worktree. `doctor` compares every project range with every other across the whole inventory.

`alignfirst project ports` prints the claimed ranges sorted by first port, with paths relative to the root. `alignfirst project free-ports --size <n> --within <first>..<last>` returns the lowest block of that size inside the caller's bounds that overlaps no project range of the scan. The bounds come from the deployment's or the team's instructions; the settings hold no machine range. The size is the project's port range: port names × expected concurrent workspaces. Unreadable projects never fail either command: the text form warns on stderr, and the JSON form lists their relative paths under `unknown`. This lookup does not reserve ports. The preparation that `alignfirst setup guide assistant-project` describes writes the block in the selected configuration's `devServer.ports`. The inventory reads nested `config.conventions`, accepts full authored recipes and inventories `workspace.portRange` without evaluating scripts.

## Caller Identity

`resolveCallerIdentity` (`src/caller-identity.ts`) names the session that calls the CLI. Watches belong to it. It reads the environment in this order, an empty value counting as unset:

1. `ALIGNFIRST_ASSISTANT_ID`: the key is `assistant:<id>`, for a non-interactive assistant.
2. The session ID variable of the single detected harness: `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID` (also Codex's marker), `PI_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID` or `GROK_SESSION_ID`. The key is `<harness>:<value>`.
3. Otherwise there is no identity: a plain terminal, OpenClaw, or several detected harnesses. A command that needs an owner then takes `--owner <key>`.

The session ID variables are stripped from every child environment with the other session variables, so a delegated agent gets its own identity from its own harness session.

## Non-Interactive Assistants and Dispatchers

`assistant new`, `resume` and `status` run the `code` engine with the role `assistant`: `runAssistant` hands them to `runCode(ctx, args, "assistant")`, and `CodeContext.role` carries the role. One engine serves both roles: adapters, profiles, models, environment construction, session file, result block, termination, authentication failure and the work-files gate. The role changes the following.

- **Arguments:** `new` accepts `--ticket`, `--message`, `--message-file`, `--dispatcher` (mutually exclusive with `--ticket`) and the run options `--profile`, `--model`, `--effort`, `--quiet` and `--meta`. `resume <sessionId>` accepts the same without `--ticket` and `--dispatcher`. The strict parser rejects `--protocol`, `--catchup` and `--no-ticket`; `quota` and `models` do not exist. The help of each command is the usage of the group. Errors, the failure diagnostic and the recorded `command` name `alignfirst assistant`.
- **Dispatcher section:** `new --dispatcher` fails with exit code 1 when the configuration of the main worktree has no `dispatcher` section: the dispatcher guide reads its settings there, wherever the session starts. `runCodeCommand` checks it right after it reads the project configuration, before any side effect: ticket, session file, model discovery. `resume` and `guide` have no such check: the dispatcher guide stops a dispatcher whose settings section says `Dispatcher: not configured.`, and has it name `alignfirst setup guide assistant-project`.
- **Ticket:** `--ticket`, or the recorded one on resume. An assistant gets no ticket inferred from its message, no catch-up and no `## Project context` section. The ticket opening, the model and effort selection, the companion creation and the sandbox directories apply as for an agent.

A dispatcher starts every assistant from its start place and names the project of the ticket in its message. `assistant new` grants the start place and its companion directory: `sandboxDirectories` (`src/code/code-cli.ts`) adds nothing for another project, and nothing at all under `pi` or with `skipPermissions`, where nothing is restricted. Dispatching across repositories is therefore proven on Pi and on profiles with `skipPermissions` only. A harness in its normal permission mode may refuse a write in another project.

### Environment

The required layer of the child environment depends on the role:

| Role | Required layer |
| --- | --- |
| `agent` | The adapter's values and `ALIGNFIRST_DELEGATED_AGENT=1`. |
| `assistant` | The adapter's values, `ALIGNFIRST_ASSISTANT_ID=<id>`, and `ALIGNFIRST_DISPATCHER=1` for a dispatcher. |

`buildAgentEnv` removes the three role variables before the required layer, so neither the caller nor a profile's `env` can set or keep them. `new` draws the assistant ID, 8 lowercase hexadecimal characters, from `randomBytes`, and takes the dispatcher role from `--dispatcher`. `resume` restores both from the latest record of the session, so the assistant keeps its role and the watches its ID owns. A record without an `assistantId` fails.

### The Role of a Session

The CLI knows the role of a non-interactive run from its environment. It keeps no record of the role of a caller, and `assistant guide` has no option for it.

| Caller | `assistant guide` (entry guide) | `assistant guide dispatcher` | `assistant new`, `assistant resume` | Held by |
| --- | --- | --- | --- | --- |
| Non-interactive assistant started with `--dispatcher` | Prints the dispatcher route only | Served | Accepted; `new --dispatcher` needs the `dispatcher` section | The CLI, from `ALIGNFIRST_DISPATCHER=1` |
| Non-interactive assistant started without it | Prints the working-session route only | Refused, as an unknown topic | Refused, exit code 1 | The CLI, from `ALIGNFIRST_ASSISTANT_ID` set and `ALIGNFIRST_DISPATCHER` unset |
| Interactive coding-agent session | Prints both routes | Served | Accepted; `new --dispatcher` needs the `dispatcher` section | Its guides only |
| No assistant: a terminal, a cron, a CI job | Prints both routes | Served | Accepted; `--profile` is required without a recognized harness, and `new --dispatcher` needs the `dispatcher` section | Nothing to hold |
| Delegated coding agent | Refused | Refused | Refused | The CLI, from `ALIGNFIRST_DELEGATED_AGENT=1` |
| OpenClaw session | Prints the OpenClaw routes | Not served | Refused | The CLI, from the `openclaw` harness |

The CLI cannot tell an interactive dispatcher from another interactive session. For an interactive session, the role therefore rests on the guides: the entry guide opens the dispatcher route only on the user's request to dispatch, in so many words, and the dispatcher guide keeps a dispatcher away from the working-session guide.

`main` runs `assertNotDelegatedAgent`, then `assertMayStartAssistant`, before parsing the arguments. The second refuses `assistant new` and `assistant resume` with exit code 1 to an assistant started without `--dispatcher`, under the `openclaw` harness, and with an invalid harness variable. `assistant status` and `assistant tree` stay available to every caller.

### Profile and Harness

`selectAssistantProfile` takes `--profile`, else the recorded named profile, else the built-ins of the caller's harness for a recorded null, else the caller's own assistant profile without following its `defaultAgentProfile`, else the built-ins of the caller's harness. The project registry selection applies to agents only. A caller with an unrecognized harness passes `--profile`.

A `codex` profile fails after the selection: `codex exec` exits when its turn ends, which kills the background runs an assistant depends on. The supported harnesses keep the session alive while its background work runs:

- `claude` waits for its background commands and wakes the session, without a limit.
- `pi` stays alive through the harness loop, which has no wake-turn cap for an assistant run and wakes it at each ended job, while others still run. It requires `@alignfirst/pi-jobs` in the Pi installation.
- `agy` waits for a non-daemon background command, wakes the session, and closes the run with a single `result`.
- `grok` waits for background commands and subagents, wakes the session and closes the run with a single joined `result`.

### Session File of an Assistant

An assistant run writes its session file at the same location as an agent run, named `<stamp>.assistant.md` (`.assistant.running.md` while it runs). Older releases take the newest `<stamp>.md` as the latest agent run; the infix keeps an assistant run out of that lookup, on a machine that shares the work files too. Four keys tell the roles apart:

| Key | Value |
| --- | --- |
| `role` | `agent` or `assistant`. An absent key reads as `agent`. |
| `assistantId` | The assistant ID; null for an agent. |
| `owner` | The caller identity key of the launcher, or null. Recorded for agent runs too. |
| `dispatcher` | The run is a dispatcher; false for an agent. |

Each group reads the records of its own role. `runCodeCommand` filters them before the resume lookup and the launch guards. A session ID or a session file of the other role fails and names the command that serves it. `status --ticket` and `--no-ticket` select the newest file of the role: `findNewestSessionFile` reads the role from the name. `--meta` selects the newest matching record of the role. `assistant status` adds `assistantId` and `owner` to the metadata. An assistant run has no protocol, so the protocol guard ignores it.

### Prompt of an Assistant

A new assistant session receives a `## Run context` section, then its message under `## Current instruction`. The run context tells it that it is an AlignFirst Assistant started by `<form> assistant new`, that it runs non-interactively and its final message is its report to whoever started it, and to run `<form> assistant guide` and follow it. Right after the line on the non-interactive run, a fixed line encourages it to give its best, to look at the big picture, and to ask only what requires the user's attention. A dispatcher receives it too. For `agy`, a line before the guide command asks for `BypassSandbox: true` on every `<form>` command, because the sandbox hides the CLI. A resumed session receives its message alone.

### Live Evidence

`scripts/assistant-live-acceptance.mjs` runs real non-interactive assistants in three scenarios: `watch`, `question` and `route`. [Pi Extensions](pi-extensions.md#checks) describes its use.

- **`agy` 1.5.29, 2026-12-11, before the script.** A headless session ran as a non-interactive assistant with the adapter's arguments, without the delegated-agent flag, once with `--dangerously-skip-permissions` and once in the sandboxed mode. Both runs read the assistant guides, launched `alignfirst code new --quiet` as a background task, ended the turn, were woken by Antigravity's system message, read `code status --result` and closed with one `result`. In the sandboxed mode, the first `alignfirst` command failed with "command not found" until the session read the sandbox rule of the guide. The agent runs lasted 15 seconds, so a long wait and a sequence of wakes stayed unverified.
- **`agy` 1.5.29, 2026-12-11, `watch` scenario.** The profile ran with `--dangerously-skip-permissions` and the model `neon`. The session made two coding runs and waited on its watch between them. It ended a turn after each background launch and was woken three times, the second after a wait of 2 hours, and closed with `Outcome: done` after 2h2m28s. Antigravity gives one `result` that joins the messages of every turn without a separator, so the report follows the earlier messages in `assistant status --result`. The sandboxed mode was not run through the script, nor were a resume or a dispatcher.
- **`pi` 1.9.0, 2026-12-11, `watch` scenario.** The profile ran in Pi's ordinary OS access, with the model `sol` and the installed `@alignfirst/pi-jobs`. The harness loop took three wake turns, the second after a wait of 2 hours, and the session closed with `Outcome: done` after 2h2m2s. The result lists the four turn messages, separated by `---- Later result ----`.
- **`pi` 1.10.0, 2026-12-12, `question` scenario.** The profile ran in Pi's ordinary OS access, with the model `sol`. The ten checks passed in 51 seconds. The assistant that lacked a ticket ID wrote a ticket-ID question to the channel file and ended with `Outcome: waiting for an answer`. So did the assistant whose project instructions say to ask the user for a value. `assistant resume` then continued that session with the answer, and the run ended with `Outcome: done`, the answer and the requested line count in its report.
- **`claude` 2.1.341, 2026-12-12, `route` scenario.** The profile ran with `--dangerously-skip-permissions` and the model `haiku`. The three checks passed: the request to dispatch reached `dispatcher`, and the request that names three tickets and the opening without a request each reached `working-session`. Each session made its call within four seconds of its start.
- **`pi` 1.10.0, 2026-12-13, `watch` scenario.** Re-run after the harness loop gained `wakeWhileRunning`, in Pi's ordinary OS access, with the model `sol` and the installed `@alignfirst/pi-jobs`. All eight checks passed in 2h2m5s (three wake turns, four results in the record).

The script runs left no watch and no activity record behind. The Claude route scenario did not exercise background work.

- **Grok Build 2.0.21, 2026-12-15, `alignfirst code` only.** A built CLI in a scratch repository launched a signed-in profile with `--model grok`, then resumed without a profile or model flag. Both runs exited `0`; exact-file `code status --result` showed the same native ID, profile and model, with blank occupancy and an explanation. The resume recalled the nonce from the first run. An empty `GROK_HOME` run exited `2` and recorded `auth_required` and `grok login` for that directory. A fourth run called `run_terminal_command`, ended its turn without polling and reported the command's output on wake. The native transcript confirmed `block_until_ms: 0`, a field omitted by the compatibility stream. The run exited `0` and sealed one Result with both turns, without duplicating their text. Folder trust stayed unchanged.

Grok Build has no live evidence as a non-interactive assistant.

#### The loop of a dispatcher

A non-interactive dispatcher ran on 2026-12-12 on real platforms: a temporary GitLab project with a one-job pipeline on shared runners, and a Linear workspace through a launcher passed with `--cli`. The dispatcher and its assistants ran on `pi` 1.10.0, in Pi's ordinary OS access, with the model `sol` and the effort `high`. `assistant new --dispatcher --profile pi` started it from an environment without a role or a harness variable, in the project's main worktree. The project set `maxParallelTickets` to 2 and its question channel to a comment on the ticket. Each of the two passes had a list of two trivial tickets as its scope. One account played the user and ran the dispatcher.

The first pass ran with auto-merge disabled and lasted 15m50s. The second ran with auto-merge enabled and lasted 10m23s.

1. **Claim and start.** The dispatcher assigned each ticket to its account, moved it to the in-progress status and started one assistant per ticket, two at a time.
2. **To a merge request.** Each assistant opened a merge request with a green pipeline and reported `Outcome: done`, in 3 to 7 minutes.
3. **Question.** One ticket lacked a decision. Its assistant posted the question as a comment on the ticket and ended with `Outcome: waiting for an answer` after 57 seconds. The dispatcher added an issue watch. The answer posted on the ticket resumed the assistant one minute later, the interval of the watch.
4. **Human review.** With auto-merge disabled, each merge request went to the code-review status under a watch. A change request posted as a comment on one merge request resumed the ticket's assistant one minute later. It pushed the change, answered on the merge request and reported `Outcome: done` 4 minutes later. After the user merged both merge requests, the dispatcher removed each workspace, refreshed the main worktree and closed each ticket.
5. **Merge gate.** With auto-merge enabled, the dispatcher recorded the head commit of each merge request, checked the pipeline and the workspace, and launched one agent run on the orange flags. It merged the merge request without a flag with `glab mr merge --sha`, on the recorded commit. It posted the flag of the one that adds a dependency as a comment and sent it to human review. It closed that ticket after the user's merge.
6. **End.** Each pass ended with `Outcome: done` and a report ticket by ticket. No watch, workspace or activity record was left.
7. **Without a user or an identity.** The dispatcher ran non-interactively, and `assistant tree --all` showed it under `terminal`.

The thirteen pipelines of the project passed, so the CI path was exercised.

A first attempt of the first pass showed a defect, fixed before the two passes above. The harness loop of Pi woke a session only once none of its jobs ran. The dispatcher kept `watch next` in the background and never learned that its assistants had exited. An assistant run now wakes at each ended job (`wakeWhileRunning`, [Pi Extensions](pi-extensions.md#harness-protocol)). In that attempt, the dispatcher had also added a list watch on the ready tickets under a list scope; the guide now ties that watch to the project scope.

The run does not prove:

- the interactive dispatcher beyond its route;
- the project scope, which stands until the user stops it, and the epic scope;
- a dispatcher started by a dispatcher;
- a dispatcher or an assistant on `claude` or `agy`;
- a compaction of the dispatcher's session;
- an `Outcome: failed`, questions left in a report, and a ticket left out;
- an approval or a review verdict: the review was a comment, since one account played both parts.

## Live Registry

`src/activity.ts` lists the long commands running on the machine. A command writes `<home>/.alignfirst/activity/<uuid>.json` when it starts (`openActivity`), and removes it on `close` or on the exit of its process. Writing and removing a record are best-effort: an I/O failure is ignored silently, so the registry never blocks, fails or alters the exit code of a run. The record holds `kind` (`agent`, `assistant` or `watch`), `owner` (the caller identity key of the launcher, or null), `assistantId`, `pid` and `pidStartTime` of the CLI process, `cwd`, `ticket`, the absolute `sessionFile` and `startedAt`.

`listActivity` returns the live records. It deletes a record whose process is conclusively gone, with the probe that seals stale session files (`isProcessGone`, `src/process-probe.ts`): probing the pid returns `ESRCH`, or its Linux start time differs from the recorded one. A file that does not parse is skipped, not deleted.

The writers are `code new`, `code resume`, `assistant new`, `assistant resume` and `watch next`. `runSession` opens the record of a run once its session file exists, with the kind of its role, its real working directory and the absolute path of the running session file. A `finally` closes it. The termination path ends with `process.exit`, which the exit handler covers.

### The Tree

`alignfirst assistant tree [--all] [--json]` (`src/assistant/tree.ts`) reads the live records, the stored watches of each node (`listWatches`) and one `ps -A -o pid=,ppid=,rss=` call, which runs only when an assistant record is live. `buildAssistantTrees` builds the trees from them without side effects:

- The root is the caller identity key, null for a caller without identity.
- A node is a live `assistant` record whose `owner` is the key of the root or of another node, under which it hangs. Its own key is `assistant:<id>`.
- The root and each node carry their live agent records, their stored watch count, and `waiting` when a live `watch` record has their key as owner.
- `--all` builds one tree per owner that is not a live assistant. A null owner prints as `terminal`.

`--json` prints the root, or the array of roots with `--all`, with the memory in bytes. The counts cover what the CLI launched: a harness's native subagents and background commands are invisible to it. The memory of a node sums the resident memory of its CLI process and every descendant, its agents and the assistants it started included. It misses detached processes, is null when `ps` fails, and the text form labels it approximate. The root has no memory figure.

## Former Names

The assistant was the `aligndev` CLI until its merge into `alignfirst`. Until version 1, a compatibility layer reads the former names. Each piece carries the comment `// compat(aligndev): remove in v1`.

| Former name | New name | Compatibility |
| --- | --- | --- |
| `~/.alignfirst/aligndev.settings.json` | `~/.alignfirst/settings.json` | Read with a warning; see [The Old Settings File](#the-old-settings-file) |
| `_aligndev/` session directories | `_sessions/` | Read beside the new name (`SESSION_DIR_NAMES`, `src/plans/session-dirs.ts`), excluded from snapshots, archived; never renamed |
| Registry keys `aligndev` and `items._aligndev` | `assistant` and `items._sessions` | Read silently; a written entry takes the new keys. See [Companion Directories](companion-directories.md) |
| `ALIGNDEV_ASSISTANT_HARNESS` | `ALIGNFIRST_ASSISTANT_HARNESS` | Read after the new variable; removed from the child environment |
| `~/.alignfirst/aligndev.store.sqlite` | `~/.alignfirst/assistant.store.sqlite` | Never read: the model lists refill on demand |
| `setup guide aligndev-settings` | `setup guide settings` | Alias |
| `alignfirst assistant-instructions` | `alignfirst assistant context` | Hidden alias |

`detectLegacyNames` (`src/legacy-names.ts`) reports the leftovers to `doctor` and to the `setup status` report, which route to `alignfirst setup guide upgrade`. The final `aligndev` release on npm still names bare `alignfirst setup`, which prints the entry guide (see [Releasing](releasing.md#retiring-a-package)).

## Integration Tests

From the repository root, run the complete `npm run build`, then `npm run test:integration --workspace alignfirst`. It runs `test/e2e/`, which `npm test` leaves out. A filtered integration file requires the same build. The preflight checks only that the built artifacts exist: rebuild after a source change.
