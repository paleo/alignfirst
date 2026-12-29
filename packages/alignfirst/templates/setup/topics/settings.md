# Machine Settings

`{{ALIGNFIRST_HOME}}/settings.json` holds the machine-wide settings of AlignFirst: the CLI pin and updates, the manager of the skills, the profiles that tell `{{CMD}} code` which coding agent to launch and how, the dev-server defaults, the projects root, the sync preferences, the judge of command watches, the awareness check and the ticket handover. The file is optional, and so is every key: without profiles, a Claude Code, Codex, Pi, Antigravity or Grok Build assistant delegates with the built-in defaults of its own harness.

This topic is the reference of the file. `{{CMD}} setup guide coding-agent-assistant` holds the setup procedure of a developer's machine; an OpenClaw deployment follows the `alignfirst-openclaw-setup` skill.

Only two commands rewrite the settings file. `{{CMD}} install` adds `autoUpdate` and `preferInstalled` when they are absent, and `{{CMD}} uninstall` removes `preferInstalled`. Both keep the other keys, the file's mode and a symlink.

## The AlignFirst home

The AlignFirst home is the directory that holds the settings file. By default, it is `~/.alignfirst`. The variable `ALIGNFIRST_HOME` names another directory by its absolute path, without `~`. Set it in the environment of each shell or service that runs the CLI. The sessions that the CLI launches then receive it, and a profile can neither set nor remove it. `{{CMD}} doctor` prints the directory in use.

These follow the variable:

- the settings and the global assistant instructions;
- the assistant store, the watches, and the locks and logs of the dispatchers;
- the companions and their registry.

These stay per OS account: the installed releases, the launcher, the `PATH` entry, the shell profile and the managed skills. Each AlignFirst home pins its own release through the `cliVersion` of its settings, inside the one store of releases.

`{{CMD}} install`, `update`, `uninstall` and `skills` act on the whole OS account, and read only the settings of the AlignFirst home they run under:

- An `update` from one home moves the default release for all. It also refreshes the skills, unless that home pins another release or sets `manageSkills: false`. A `cliVersion` keeps its home on its release.
- `update` can prune a release that only another home pins, after 30 days without use. The next call under that home fetches it again.
- `manageSkills` and the Claude directories of the profiles count for the home in use only. Set the same `manageSkills` in each home, and run `{{CMD}} skills update` under each home whose profiles name a Claude directory.

Several AlignFirst homes make separate instances, for separate contexts of one person, such as two organizations. A repository belongs to one instance: the instances do not coordinate, so two of them could run two dispatchers on it. People who share a machine use separate OS accounts, because one account shares its logins and files.

## Root keys

- `cliVersion` — the exact `alignfirst` version required on the machine; see `{{CMD}} setup guide pin`.
- `autoUpdate` — `true` lets the installed CLI update itself in the background; see `{{CMD}} setup guide install`.
- `preferInstalled` — `true` sends a package-runner call to the installed CLI; see `{{CMD}} setup guide install`.
- `manageSkills` — `false` hands the global skills to another tool, such as `npx skills`; absence means `true`. No command writes it. See `{{CMD}} setup guide skills`.
- `code` — the profiles of the assistant; see "The `code` section" below.
- `awareness` — `true` enables the regular check of quotas and messages. The guides then tell an assistant to run `{{CMD}} assistant awareness`, each run of a coding agent is told to run `{{CMD}} message check`, and `{{CMD}} message send` accepts every target. Default false. A non-interactive assistant other than a dispatcher, and the coding agents it launches, check whatever the value. Under `false`, `{{CMD}} message send` accepts only them, a dispatcher, a reply and a message of a discussion. The global assistant instructions say what to do with a quota warning; see `{{CMD}} setup guide coding-agent-assistant`.
- `ticketHandover` — when an interactive session hands a ticket over. Each handover starts an assistant for the ticket, with a context of its own. `"auto"`, the default: on the user's request, and by itself from its second ticket. `"manual"`: on the user's request only. A Codex session hands none over.
- `devServer.defaultMaxDurationMinutes` — machine default maximum duration for dev servers, in minutes, an integer from 1 to 525600 (one year). Absence means no limit; a project's `devServer.maxDurationMinutes` overrides it, including with `"unlimited"`.
- `project.root` — the projects directory, required by the OpenClaw playbook and, under a coding-agent assistant, by project creation, onboarding and removal. `{{CMD}} project` scans it unless `--root` names another directory. `~/` uses the configured home; a relative path resolves against the settings directory.
- `sync.archiveDays` — the staleness threshold of the automatic archive, in days, above 0; see `{{CMD}} setup guide work-files`. Default 7.
- `sync.retryMs` — how long `{{CMD}} sync` retries a busy or changing synchronization, in milliseconds, 0 or more. Default 30000.
- `watch.judge` — the judge of command watches added without `--judge-profile`: `profile`, an enabled coding-agent profile, and an optional `model` that it accepts. Without `model`, the judge uses the profile's smallest model. Without `watch.judge`, it uses the profile of a new session in the watch's directory. See `{{CMD}} watch --guide`.

  A Claude Code or Pi profile with a small model is recommended. Because the judge reads untrusted command output, Pi runs without tools, extensions, skills or MCP servers, and Claude Code disables tools, MCP servers and user, project and plugin hooks (managed hooks remain enabled). Codex, Antigravity and Grok Build retain some tools and hooks and can start configured MCP servers. Grok Build denies MCP tool calls, but local servers can still launch and remote servers can still receive connections at startup. A small model keeps each judgment cheap. This recommendation sets no default and refuses no harness.

```json
{
  "cliVersion": "<version>",
  "project": { "root": "~/projects" },
  "sync": { "archiveDays": 14 },
  "watch": { "judge": { "profile": "claude", "model": "haiku" } }
}
```

## Validation

A file that cannot be read, is not valid JSON or holds no object blocks the CLI. Every command fails with an error that names the file, except these read-only commands: `{{CMD}} --help`, `{{CMD}} --version`, the `--help` of each command, `{{CMD}} doctor`, `{{CMD}} config`, `{{CMD}} setup` and its `guide` and `status`, `{{CMD}} code status`, `{{CMD}} assistant status` and `{{CMD}} assistant tree`. `{{CMD}} doctor` reports the file. The same rule applies to the deprecated `aligndev.settings.json` while it is in use; see `{{CMD}} setup guide upgrade`.

Every command that reads a parsable file validates the whole document at each load. What is invalid is ignored with a warning on stderr.

- An unknown key is ignored with a warning.
- An invalid property is ignored with a warning that names the property and the file. The other properties apply.
- The smallest invalid part is ignored: one key, or one profile whole. A section or a map that is not an object is ignored whole.

A command that needs an ignored value fails with the same message, and never falls back to a default or to another value:

- a selection that names an ignored profile, through `--profile`, the project's registry selection, a recorded profile, a `defaultAgentProfile`, `code.fallbackProfile`, `--judge-profile` or `watch.judge`;
- a judged watch without `--judge-profile`, at its addition and at each judgment, on an ignored `watch.judge`;
- an automatic selection, without a named profile, while any profile is ignored: the ignored profile could be the one to select;
- `{{CMD}} project` without `--root`, and the guides that need the projects root, on an ignored `project.root`;
- `{{CMD}} plans auto-archive` on an ignored `sync.archiveDays`;
- `{{CMD}} sync` on an ignored `sync.archiveDays` when it archives, and on an ignored `sync.retryMs` when the work files live in a Git repository;
- a real `{{CMD}} dev` start on an ignored `devServer.defaultMaxDurationMinutes` when the project manifest omits `devServer.maxDurationMinutes`;
- the `{{CMD}} skills` commands on an ignored `manageSkills`.

An ignored `manageSkills` never counts as `true`: `{{CMD}} install`, `{{CMD}} update` and `{{CMD}} uninstall` leave the skills unchanged, with a warning. An ignored `cliVersion` only removes the global pin. An ignored `awareness` counts as `false`, and an ignored `ticketHandover` as `"manual"`. The `Assistant` item of the `{{CMD}} setup status` report lists the ignored parts of `code` and `project`.

## The assistant's harness

A harness is the software that runs a session: `claude`, `codex`, `pi`, `agy`, `grok` or `openclaw`. The assistant's harness runs the session that calls the assistant commands; the agent's harness runs the coding agent. The CLI resolves the assistant's harness at each invocation:

1. `ALIGNFIRST_ASSISTANT_HARNESS`, when set: one of the values above. Any other value is an error.
2. The detected coding agent, read from its session variables, such as `GROK_AGENT=1` for Grok Build. Several detected agents leave the harness unrecognized.
3. `OPENCLAW_SHELL=exec`, set by OpenClaw's exec runtime: `openclaw`.
4. Otherwise, the harness is unrecognized.

An agent launched from OpenClaw inherits `OPENCLAW_SHELL`, so detection comes first. The agent does not inherit `ALIGNFIRST_ASSISTANT_HARNESS`: it applies to one invocation. An operator shell on an OpenClaw account sets it to `openclaw` to read the OpenClaw guides.

The harness selects the playbook: OpenClaw's for `openclaw`, the coding-agent playbook otherwise. Under OpenClaw, `{{CMD}} assistant guide` takes `--channel <slack|discord|app>`: a Slack or Discord thread and an app conversation are separate contexts, each with its own topics. Every playbook topic requires it, `code` defaults to `app`, and `project` rejects it.

## Examples

Multiple accounts and independent quota sources:

```json
{
  "code": {
    "profiles": {
      "claude-personal": {
        "harness": "claude",
        "configDir": null,
        "defaultAgentProfile": "codex-personal",
        "unset": ["ANTHROPIC_API_KEY"]
      },
      "claude-work": {
        "harness": "claude",
        "configDir": "~/.claude-work",
        "defaultModel": "opus",
        "unset": ["ANTHROPIC_API_KEY"]
      },
      "codex-personal": { "harness": "codex", "defaultModel": "sol" },
      "pi-codex": {
        "harness": "pi",
        "defaultModel": "sol",
        "modelFamilies": { "gpt": "openai" },
        "quota": { "source": "codex" }
      },
      "pi-anthropic": {
        "harness": "pi",
        "configDir": "~/.pi/anthropic",
        "defaultModel": "opus",
        "modelFamilies": { "claude": "anthropic" },
        "quota": { "source": "claude" },
        "disabled": true
      }
    }
  }
}
```

A Claude Code session without `CLAUDE_CONFIG_DIR` is described by `claude-personal` and delegates to `codex-personal`. A session whose `CLAUDE_CONFIG_DIR` is `~/.claude-work` is described by `claude-work` and delegates to it. A Pi assistant delegates to `pi-codex`; `pi-anthropic` is disabled.

The `modelFamilies` of `pi-codex` declares `astra`, `sol`, `terra` and `luna`: `sol` selects the newest `gpt-…-sol` model that Pi lists under its `openai` provider. `pi-anthropic` declares `fable`, `opus`, `sonnet` and `haiku` under `anthropic`. Availability depends on Pi's catalog and credentials.

An account shared by OpenClaw and coding-agent sessions:

```json
{
  "project": { "root": "~/projects" },
  "code": {
    "fallbackProfile": "service-pi",
    "profiles": {
      "openclaw": { "harness": "openclaw", "defaultAgentProfile": "service-pi" },
      "service-pi": { "harness": "pi", "configDir": null },
      "service-codex": { "harness": "codex", "configDir": null }
    }
  }
}
```

OpenClaw sessions delegate to `service-pi`. A Codex session on that account is described by `service-codex` and delegates to it. A shell without a recognized harness uses `code.fallbackProfile`.

## The `code` section

- `code.profiles` — named profiles, each with a required `harness`. Names and references are exact, nonblank strings. Profiles have no inheritance or merging.
- `code.fallbackProfile` — the profile used when the assistant has no profile and its harness has no built-in defaults: an `openclaw` harness without an `openclaw` profile, or an unrecognized harness.

## Coding-agent profile

- `harness` — `claude`, `codex`, `pi`, `agy` or `grok`: the agent's harness.
- `defaultAgentProfile` — the profile a session delegates to when this profile is the assistant's profile. Without it, the profile delegates to itself. It is followed once.
- `disabled` — `true` makes the profile absent for the CLI. Its shape is still validated.
- `default` — optional boolean. When several enabled profiles describe the session, the one flagged true is the assistant's profile. At most one true flag per harness is allowed among enabled profiles, even with a named choice. Omitted and false are equivalent.
- `configDir` — the native directory; see "Native-directory selection" below.
- `env` — literal environment values for non-secret configuration. No interpolation or shell expansion. Keep credentials in native stores or separately provisioned process environments.
- `unset` — inherited variables to remove, including API keys that select an unintended authentication route. A variable cannot occur in both `env` and `unset`.
- `defaultModel`, `models`, `modelFamilies`, `modelAliases` — see "Models" below.
- `efforts`, `defaultEffort` — see "Efforts" below.
- `skipPermissions` — defaults to false. Claude uses `--permission-mode auto`, or `--dangerously-skip-permissions`; Codex uses `--sandbox workspace-write`, or `--dangerously-bypass-approvals-and-sandbox`; Antigravity uses its auto mode, or `--dangerously-skip-permissions`. Grok Build uses `--permission-mode auto`, or `--always-approve`. Pi ignores this setting. See "Permissions" in `{{CMD}} setup guide coding-agent-assistant`.
- `quota` — see "Quota" below.

An `openclaw` profile describes an OpenClaw assistant and launches nothing. It accepts `harness`, a required `defaultAgentProfile` and `disabled`; any other recognized profile key is an error. At most one is enabled.

## Native-directory selection

`configDir` selects native storage through `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR` or `GROK_HOME`. It has three states:

- **Omitted:** inherit the caller's variable unless profile `env` or `unset` changes it; without a variable, native defaults apply. Ordinary Claude, Codex, Pi and Grok Build setup omits it.
- **Null:** deliberately remove the variable to force native-default directory behavior despite an inherited override. `"configDir": null` resets directory routing only; HOME, PATH and API-key precedence remain unchanged.
- **String:** resolve and set the variable for an intentional selection, such as `"~/.claude-work"`. A string naming a default path remains an explicit selection. `~/` uses the configured home; relative paths use the settings directory.

The same value decides which sessions the profile describes: null a session whose variable is unset, a path a session whose variable names the same directory, and omitted any session that no null or path profile describes. A variable set to the native default path does not match null.

On macOS, explicitly setting `CLAUDE_CONFIG_DIR` to the default path can select different Keychain credentials from leaving it unset. Confirm the user's intended mode before changing an existing selection. The CLI performs no settings rewrite, automatic login or credential transfer.

A string or null `configDir` conflicts with its matching native variable in `env` or `unset`.

An `agy` profile rejects `configDir`. Antigravity keeps one store under `~/.gemini` and its account in the OS keyring: one account per OS user.

## Selection

The assistant's profile is the enabled profile that describes the session: the `openclaw` profile under OpenClaw, or a profile of the session's coding-agent harness whose `configDir` matches. An exact `configDir` match wins over an omitted one. Among several candidates, the one flagged `default: true` wins; without a flag, the launch fails and lists them. `{{ALIGNFIRST_HOME}}/ASSISTANTS.<profile>.md`, when it holds text, replaces `ASSISTANTS.md` for the sessions of that profile. Without a profile, or with several candidates left, `ASSISTANTS.md` applies.

Selection for new sessions, help and `guide code`:

1. `--profile`.
2. The project registry selection.
3. On resume, the latest recorded named profile.
4. The assistant profile's `defaultAgentProfile`, or the assistant's profile itself.
5. Without an assistant's profile: the built-in defaults of a Claude Code, Codex, Pi, Antigravity or Grok Build harness, or `code.fallbackProfile` for an `openclaw` or unrecognized harness. Without that key, the error names the remedies.

A named reference never falls through: it fails when its profile is missing, disabled or `openclaw`. Project selections match the actual working directory, linked worktrees included; help, guide, quota and models need no `.plans` or Git repository. `--profile` is rejected on status and unrelated guide topics. `{{CMD}} assistant guide code` lists every enabled coding-agent profile with its harness and models, for a launch with `--profile <name>`.

## Models

Every profile accepts a closed list of model names, which the assistant sees in order, biggest model first.

- `defaultModel` — new-session default, validated against the accepted names. Omission uses the native default.
- `models` — the accepted model names, in the order the assistant sees them. Without it, or with an empty list, a profile accepts its built-in aliases, then its `modelAliases` names. A profile that mixes families or adds names declares `models` to set the order. A Pi profile that declares nothing accepts no model: it runs Pi's own default and rejects `--model` and `defaultModel`. Built-in aliases go from the biggest model to the smallest:

  | Harness | Built-in aliases | Pattern |
  | --- | --- | --- |
  | `claude` | `fable`, `opus`, `sonnet`, `haiku` | none: the name passes unchanged |
  | `codex` | `astra`, `sol`, `terra`, `luna` | `gpt-{latest}-<alias>` |
  | `agy` | `carbon`, `neon`, `hydrogen` | `gemini-{latest}-<alias>` |
  | `grok` | `grok` | `grok-{latest}` |
  | `pi` | those of its `modelFamilies`, in the order of the settings | see `modelFamilies` |

- `modelFamilies` — Pi only. Maps a model family to the text placed before its model names: the Pi provider as the first column of `pi --list-models` prints it, optionally followed by the id prefix of a gateway, as in `openrouter/openai`. Each entry declares the aliases of its family:

  | Family | Aliases | Pattern |
  | --- | --- | --- |
  | `gpt` | `astra`, `sol`, `terra`, `luna` | `<prefix>/gpt-{latest}-<alias>` |
  | `claude` | `fable`, `opus`, `sonnet`, `haiku` | `<prefix>/claude-<alias>-{latest}` |
  | `gemini` | `carbon`, `neon`, `hydrogen`, `flash` | `<prefix>/gemini-{latest}-<alias>` |

  An id of another shape, such as Bedrock's `us.anthropic.claude-opus-…`, is declared through `modelAliases`.
- `modelAliases` — maps a name to a selector. The CLI validates the chosen name, expands it once, then replaces a built-in alias with its pattern. An entry named like a built-in alias overrides it. A full native selector pins one model, as in `"kimi": "moonshotai/kimi-k3.1-pro"`. A selector with `{latest}` follows the newest version, as in `"glm": "zai/glm-{latest}"` for the `glm` models of Pi's `zai` provider.

### Model patterns

A selector that holds `{latest}` is a pattern, in a `modelAliases` target or a `models` entry. The placeholder stands for a version, and the CLI selects the newest one in the model list it remembers. The built-in aliases of `codex`, `agy`, `grok` and `modelFamilies` are patterns. A `claude` profile rejects `{latest}`: Claude Code resolves its model names itself.

- A pattern holds `{latest}` once and matches a whole name, so a variant with a further suffix never matches. A pattern takes no thinking suffix.
- A version is a major number, optionally followed by `.` or `-` and a minor number, each of one to three digits. `{latest}` therefore never stands for a date.
- The launch fails when several names share the newest version.
- Antigravity lists each model once per effort level. A pattern matches such an id with or without its effort ending, and selects the id without it.

### The model memory

The model memory keeps the model list of each harness and profile, so a `{latest}` pattern needs no catalog command at each launch. It lives in the assistant store, `{{ALIGNFIRST_HOME}}/assistant.store.sqlite`: a SQLite file shared by the CLI processes that use this AlignFirst home, created at the first use. The store also holds the quota readings, the feedback and the state of the dispatchers. It stays local to the machine, because it holds paths and native CLI versions.

A Pi extension can add models, and Pi loads the project extensions from `.pi` in its working directory. So a working directory that holds `.pi` has its own Pi lists. A launch reads the native CLI version (`codex --version`, `pi --version`, `agy --version` or `grok --version`), then resolves from the remembered list. The catalog command runs again when the list is missing, on the first use of a day, after an upgrade of the native CLI or a change of its native directory, and when the list cannot resolve the pattern. When the command fails, the list of the same native directory still serves if it resolves the pattern.

`{{CMD}} code models [--profile <name>] [--refresh]` shows the accepted names and what they select in the remembered list. By default it covers all enabled named coding profiles, or the effective built-in profile when none are enabled. `--profile` selects one named profile. `--refresh` fetches the lists first and exits with 1 when a pattern has no single match. A fixed selector is shown as written: the first launch checks it.

After switching Grok teams in the same `GROK_HOME`, run `{{CMD}} code models --profile <name> --refresh` for the affected profile. The remembered list can still contain the previous team's models that day. If you use built-in Grok with no enabled named coding profiles, run `{{CMD}} code models --refresh` from a Grok session. If any named coding profile is enabled, configure and use a named Grok profile for that `GROK_HOME` instead.

The model lists and the quota readings work without the assistant store. When the file cannot be opened, read or written, or comes from a newer CLI, the CLI leaves it untouched. It then runs the catalog command at each launch, and the quota reader at each `{{CMD}} code quota`. `{{CMD}} code models` reports the reason. The feedback and dispatcher commands need the store, and fail with the reason. The store needs Node.js 22.13 or later, or Bun.

## Efforts

- `efforts` — a nonempty list replaces the harness's built-in effort levels and bounds what `--effort` accepts. An empty list adds no override. Entries are free strings, so a level the CLI does not know can be listed.
- `defaultEffort` — pins new sessions to one of the accepted levels. Without it, a session launched without `--effort` runs at the native default, which the CLI does not read.

| Harness | Built-in levels | Native argument |
| --- | --- | --- |
| `claude` | `low`, `medium`, `high`, `xhigh`, `max` | `--effort <level>` |
| `codex` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | `-c model_reasoning_effort="<level>"` |
| `pi` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | `--thinking <level>` |
| `agy` | `low`, `medium`, `high`, `xhigh`, `max` | `--effort <level>` |
| `grok` | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | `--effort <level>` |

The level reaches the native CLI unchanged. The CLI checks no level against the model: Claude falls back to a supported level, Pi clamps it, Codex passes it through, and Antigravity fails the run on a level the model lacks. Grok Build warns and ignores a level the model lacks; it rejects unknown levels. Under Pi, an effort overrides a thinking suffix of the model selector.

## Quota

`quota` selects an independent native usage reader: `source` is `claude`, `codex`, `agy`, `grok` or `none`, with optional `configDir`, `env`, `unset`. An `agy` source rejects `configDir`. `none` disables quota and accepts no other recognized options. Omitted quota uses the coding environment of Claude Code, Codex, Antigravity or Grok Build; Pi requires an explicit source.

`{{CMD}} code quota [--profile <name>] [--refresh]` prints the limits of every enabled coding-agent profile that has a quota source, or of the one that `--profile` names. Without an enabled profile, it uses the effective built-in one. The sessions of the machine share each reading, a report or a failure, for 15 minutes; `--refresh` reads again. The command exits with 1 when a reading failed. It needs neither a ticket nor `.plans` and starts no coding session.

Explicit quota settings start from the caller environment without its launcher variables, apply only their own `unset`, `env` and source-specific `configDir`, then strip the assistant's session identities. Coding-profile overrides and Pi credentials are not copied into the quota environment. The path and validation rules of the coding profile apply.

Select quota storage only when needed: omission inherits independently from the original caller, null removes the source's native directory variable, and a string selects explicit storage. Coding and explicit-quota directory resets do not affect each other; neither selects Pi's store.

Pair each Pi profile with the intended native account, using a custom quota directory when the native CLI supports it and you need a separate account; "Optional quota setup for Pi" in `{{CMD}} setup guide coding-agent-assistant` gives the procedure. Reports name the profile and native source; the limits belong to that CLI's account. The CLI does not verify that it matches Pi's account or infer it from a model. Native requests time out after 30 seconds and await bounded process cleanup.

## Agent environment

The agent inherits the caller environment without what a package launcher injected: every lowercase `npm_*` variable, `INIT_CWD`, `NODE` when it equals `npm_node_execpath`, and the leading PATH entries that end in `node_modules/.bin` or `node-gyp-bin`. Uppercase variables such as `NPM_TOKEN` stay. To pass npm settings to the agent, use `.npmrc`, an uppercase `NPM_CONFIG_*` variable or the profile's `env`.

The CLI then removes `unset`, and applies `env` and the directory selection: it sets a string, or removes the native variable for null. Every coding agent's session identity, `AI_AGENT` included, and `ALIGNFIRST_ASSISTANT_HARNESS` are stripped afterward, and required adapter values win. `OPENCLAW_SHELL`, the trace variables `TRACEPARENT` and `TRACESTATE`, and host-app variables such as `PASEO_AGENT_ID` pass through; list them in `unset` to remove them. The same finalized environment reaches discovery, execution and native context lookup.

`GROK_AGENT` is stripped even when set in a profile's `env`, so it cannot select a Grok agent definition. `GROK_HOME` still selects the native directory.

Help, guides and failures identify native storage selected through a string `configDir`, a null reset, profile environment overrides, inherited variables or profile removal. They show environment-variable names and origins, never their values. No environment values are printed or saved in run metadata.

Login must reproduce that effective environment and cwd. Authenticate under the selected native configuration before launching. Never retry against another account after an authentication or missing-conversation failure.

## Resume

Resume requires the same native agent and, for Pi, the same real directory. A selected account must contain the native conversation; failure never falls back to an old profile or accepts a new conversation. An unknown conversation fails the run, and the child is stopped before it executes the prompt.

`--model` overrides the recorded user-facing model; otherwise that name is retained and validated under the current profile. A disallowed retained name requires an explicit replacement; a recorded null keeps the native conversation's model. Retained aliases use the selected profile's current mappings, so changing a mapping can change the native target.

`--effort` likewise overrides the recorded effort; otherwise it is retained and validated under the current profile, and a recorded null keeps the native default. The CLI passes the effective effort on every run, new or resumed. Profile defaults apply only to new sessions.

Session metadata records profile, agent, chosen name, native ID and cwd; historical records with blank or missing profiles read as null. Unless `--profile` or a project registry selection replaces null, resume uses the built-ins of the assistant's harness, ignoring configured profiles and flags, and records null in the new run. An `openclaw` or unrecognized harness fails. Original records remain unchanged. A deleted recorded name needs `--profile` or a project replacement; automatic selection cannot rescue it. Status reads durable metadata even when launch settings are invalid or a profile has been deleted.

## Retired keys

Unknown or obsolete keys at the settings root, `code`, each profile and each quota object are ignored with warnings on stderr. Profile names, environment names and model aliases remain dynamic map keys. These warnings omit values, redact dynamic map names and escape control characters. Invalid values follow "Validation" above, and duplicate defaults fail.

`{{CMD}} setup guide upgrade` holds the conversion of each retired key:

- `projectsRoot` — renamed `project.root`; see "Replace AlignDev with AlignFirst Assistant".
- `platform` — the assistant's harness is resolved at each invocation.
- `portRange` — pass the bounds to `{{CMD}} project free-ports --within <first>..<last>`, and state a deployment's range in its own instructions.
- `code.profile` — set the assistant profile's `defaultAgentProfile`, or `code.fallbackProfile`.
- `code.quotaCheck` — replaced by the root key `awareness`.
- A profile's `agent` — renamed `harness`. As a one-off exception, a profile with `agent` and no `harness` still loads: `agent` reads as `harness`, with a deprecation warning. Beside `harness`, `agent` is ignored. See "Convert AlignDev Harness Settings".
- `code.defaultProfiles` — move needed preferences to matching profiles' `default: true` and remove the map. Keep profile names unchanged; see "Convert AlignDev Profile Defaults".
- Direct `code.agent/defaultModel/models/skipPermissions/unset` — they no longer select or configure an agent. Move them manually into a named profile and select it through the assistant profile's `defaultAgentProfile` or `code.fallbackProfile`; see "Convert AlignDev Launch Settings".
