# A Coding Agent as the Assistant

Claude Code, Codex, Antigravity, Grok Build or a persistent Pi session can act as the AlignFirst Assistant. It works on the repository where its session starts, and on any project designated by a path. It follows the playbook of `{{CMD}} assistant guide` and delegates through `{{CMD}} code`. The assistant's harness and the agent's harness are independent.

Supported systems: Linux, macOS, and Windows through WSL.

## 1. Prepare the project

The project meets the contract of `{{CMD}} setup guide assistant-project`. For a repository that must stay untouched, follow `{{CMD}} setup guide companion`; companion selection requires authorization and preserves old project content without copying it.

A fresh harness worktree can be adopted in place through `{{CMD}} workspace setup` after the playbook selects its branch.

Retired wrappers, settings or state require `{{CMD}} setup guide upgrade-workspaces`.

## 2. Configure the assistant (recommended)

Without settings, the agent runs with the built-in defaults of the assistant's harness. To configure profiles, write the `code` section of `{{ALIGNFIRST_HOME}}/settings.json`:

```json
{
  "code": {
    "profiles": {
      "claude-personal": { "harness": "claude", "defaultAgentProfile": "codex-personal" },
      "codex-personal": { "harness": "codex" }
    }
  }
}
```

A profile's required `harness` is `claude`, `codex`, `pi`, `agy` or `grok`. Profiles are complete, without inheritance.

The assistant's profile is the enabled profile that describes the session. It launches the agent itself, or delegates to the profile named by its `defaultAgentProfile`. In the example, a Claude Code session delegates to Codex through `codex-personal`; a Codex session matches it and delegates to Codex too.

Read `{{CMD}} setup guide settings`, the reference of the file, before writing anything beyond the cases below.

Creating a project, onboarding a repository and removing a project require `project.root`, the directory that holds the projects, such as `"project": { "root": "~/projects" }`.

Omit `configDir` for ordinary Claude, Codex, Pi and Grok Build setup. Ask about it only when the user wants a specific native configuration.

For existing settings, follow the sections "Replace AlignDev with AlignFirst Assistant", "Convert AlignDev Launch Settings", "Convert AlignDev Profile Defaults", "Convert AlignDev Harness Settings", "Declare AlignDev Pi Models" and "Declare AlignDev Antigravity Models" of `{{CMD}} setup guide upgrade`.

### Models

A `claude`, `codex`, `agy` or `grok` profile accepts the built-in aliases of its harness without any declaration. A Pi profile accepts only the models it declares. Ask the developer which providers Pi uses, and read `pi --list-models`. Then declare each model:

- A `gpt`, `claude` or `gemini` model whose ID follows its family pattern: map the family to its provider in `modelFamilies`, as the first column of `pi --list-models` prints it. `{ "gpt": "openai" }` declares `astra`, `sol`, `terra` and `luna`.
- Any other model: one `modelAliases` entry, with `{latest}` in place of the version, as in `"glm": "zai/glm-{latest}"`. Write an ID without a version number in full.

To add a native name to a `codex`, `agy` or `grok` profile, target it from `modelAliases` or list it in `models`. Read the account's catalog with `agy models` for Antigravity or `grok models` for Grok Build. A profile that mixes families or adds names declares `models`, biggest model first: a nonempty list replaces the accepted names.

"Models" in `{{CMD}} setup guide settings` gives the built-in aliases, the family patterns and the `{latest}` rules.

Check a declaration with `{{CMD}} code models --refresh --profile <name>`: it looks the model list up, shows the model each name selects, and fails when a pattern has no single match. It shows a fixed selector as written: the first launch checks it. For a project that holds `.pi`, run the check from the project directory: Pi's extensions there can add models.

### The judge of command watches

Propose `watch.judge` to the developer, with a Claude Code or Pi profile and a small model, such as `"watch": { "judge": { "profile": "claude-personal", "model": "haiku" } }`. The judge reads untrusted command output. The developer decides; see the tool, MCP and hook limits under `watch.judge` in `{{CMD}} setup guide settings`.

### Credentials

Check whether the developer's shell exports `ANTHROPIC_API_KEY` (Claude Code) or `CODEX_API_KEY` (Codex). Check the names only; never print the values. The agent runs non-interactively (`claude -p`, `codex exec`), where such a key overrides the subscription login, even when the developer's own session declined it. When the developer wants the agent on their subscription, list the key in the profile's `unset`:

```json
{
  "code": {
    "profiles": {
      "claude-personal": {
        "harness": "claude", "unset": ["ANTHROPIC_API_KEY"]
      }
    }
  }
}
```

For a Pi agent, start `pi` under the account and configuration the agent will use and run `/login <provider>`, or configure the provider's credentials. Pi uses its native credential precedence; the Claude and Codex environment-key rules above do not apply. Inspect only credential-variable names, never values. Saved project trust must cover the execution directory and the required project resources; do not force `--approve` to bypass missing trust.

For Antigravity, start `agy` interactively as the OS user who will run the agent and sign in. For Grok Build, run `grok login` as that user. Its configuration, credentials and sessions live in `GROK_HOME`, defaulting to `~/.grok`.

Before login, reproduce the agent's effective environment and cwd: apply the profile's `unset`, `env` and `configDir`, including HOME, PATH and credential routing. `{{CMD}} code --help` prints the login command of the selected profile, and so does a run that ends with `auth_required`. Both omit the profile's `env` values. A bare login in another shell may select another account.

### Optional quota setup for Pi

Pi does not need any of these CLIs to run, including when it uses a ChatGPT subscription. Each native quota source requires its own CLI. Without an explicit source, Pi has no quota reader.

1. **Choose the source deliberately:** `codex`, `claude`, `agy`, `grok` or `none`. Never infer the provider or account from a model alias. Native quota reports describe the selected CLI's account limits, not arbitrary API billing or another provider's allowance. Use `none` when no native account quota is relevant.
2. **Install the chosen CLI if it is absent** from the quota environment's PATH. Obtain approval before a global installation. For Claude Code and Codex, these vendor installers place the binary in `~/.local/bin`; add that directory to PATH when it is missing. For Antigravity or Grok Build, follow the vendor's installation instructions.

   ```sh
   curl -fsSL https://chatgpt.com/codex/install.sh | sh   # Codex
   curl -fsSL https://claude.ai/install.sh | bash         # Claude Code
   ```

   For Codex, `npm install -g @openai/codex` under the account's Node is the alternative.
3. **Configure quota in the Pi profile** in `{{ALIGNFIRST_HOME}}/settings.json`. For example:

   ```json
   {
     "code": {
       "profiles": {
         "pi-quota": {
           "harness": "pi",
           "quota": {
             "source": "codex",
             "configDir": "~/.codex-pi-quota",
             "unset": ["CODEX_API_KEY", "OPENAI_API_KEY"]
           }
         }
       }
     }
   }
   ```

   "Quota" in `{{CMD}} setup guide settings` defines the quota environment and the states of `quota.configDir`. Choose a directory only when needed: a string sets explicit storage, as in this custom-account example. For an ordinary Claude quota source, `{ "source": "claude" }` needs no directory field.

   For Claude subscription quota, replace the quota object with `{ "source": "claude", "configDir": "~/.claude-pi-quota", "unset": ["ANTHROPIC_API_KEY"] }`. For Grok Build, use `{ "source": "grok" }` and set `configDir` only when you need to select a specific `GROK_HOME`. To disable quota, use only `{ "source": "none" }`.
4. **Authenticate the native CLI separately.** The human completes login under the same OS user, cwd and effective environment or configuration directory as the quota query. Reproduce quota's `unset`, `env` and `configDir`, including HOME, PATH and any credential routing. Pi's `auth.json` and `/login` credentials are not imported into the quota CLI. Never copy tokens between their stores.

   For the Codex example above, with ordinary HOME and PATH and no additional credential routing:

   ```sh
   mkdir -p "$HOME/.codex-pi-quota"
   env -u CODEX_API_KEY -u OPENAI_API_KEY CODEX_HOME="$HOME/.codex-pi-quota" codex login
   ```

   For the Claude subscription alternative:

   ```sh
   mkdir -p "$HOME/.claude-pi-quota"
   env -u ANTHROPIC_API_KEY CLAUDE_CONFIG_DIR="$HOME/.claude-pi-quota" claude auth login --claudeai
   ```

   For the Grok Build source, run `grok login` in the quota environment.

   Adapt these commands to the actual quota environment; a bare login in another shell may authenticate another store or route. Inspect credential-variable names only. Keep secrets out of chat, settings examples, shell history and logs. Complete browser or device authentication privately.
5. **Confirm the intended account pairing.** When quota should represent Pi's allowance, compare the identity and organization or workspace selected during the native login with those used for Pi's relevant provider login. A shared email alone may not establish the same allowance. For existing logins, use the provider's account UI or native identity information where available; do not dump credential files. The CLI does not verify account identity. A successful login or quota retrieval alone does not prove a match.

   Once separately authenticated, `{{CMD}} code quota --profile pi-quota --refresh` reads the selected native account's limits. The report labels the profile and source, not a verified Pi account. If the pairing cannot be established, treat it only as that CLI's quota or select `none`.

For an OpenClaw Pi deployment, installation and native authentication target the service account and its effective service environment instead; follow the `alignfirst-openclaw-setup` skill.

### Global assistant instructions

`{{ALIGNFIRST_HOME}}/ASSISTANTS.md` is optional. It holds the developer's instructions to the assistant for every project, such as:

```markdown
Use the `claude` profile by default, `pi` for code reviews and `agy` for consultations.
```

Such an instruction names profiles of `{{ALIGNFIRST_HOME}}/settings.json`, and a missing one fails the launch. The assistant applies it through `--profile`, which outranks the selection of the companion registry.

The instructions may also say what to do when a profile runs out of quota, such as "When `claude` has used 90% of its week, run the protocols on `codex`." With `awareness: true` in `{{ALIGNFIRST_HOME}}/settings.json`, the assistant reads the quota warnings before each protocol run.

`{{ALIGNFIRST_HOME}}/ASSISTANTS.<profile>.md`, when it holds text, replaces `ASSISTANTS.md` for the sessions whose assistant's profile is `<profile>`. A session without an assistant's profile, or with several candidates, gets `ASSISTANTS.md`.

`{{CMD}} assistant guide` prints the file that applies at the start of every session, and on every activation under OpenClaw. Keep it short: past about 20,000 characters, a harness may truncate it.

Rules for the coding agents stay in each harness's own global files.

### Feedback

The assistants record what surprised them in AlignFirst, in a project's setup or on the machine, in one list per AlignFirst home. A report on a known entry counts instead of repeating it. An entry is `pending`, `escalated` or `dismissed`, and a new report keeps its state.

`{{CMD}} doctor` prints the number of pending entries, and `{{CMD}} feedback list` the entries. Once an issue exists, `{{CMD}} feedback mark-escalated <id> --issue <url>` records it. The user closes an entry that will not be fixed with `{{CMD}} feedback dismiss <id> --reason "..."`.

Each report names its project with `--project <path>`, since a session may work on another project than the one it runs in. An entry belongs to the project of its first report, which wrote its title and message. A dispatcher session reads the entries of its start place alone, so the issue it creates carries no text recorded for another project. A dispatcher that covers several projects leaves the feedback of the others pending.

### Accounts of watched platforms

A watch polls GitHub, GitLab or Linear later, from the process that runs `watch next` or `dispatcher run`, with the account that is active then. When the developer uses several accounts or workspaces, write one launcher per account. The launcher of a project's tracker goes in `tracker.cli` (`{{CMD}} setup guide assistant-project`), and the assistant instructions name the others, such as "For the repositories of `acme`, pass `--cli gh-acme` to `watch add`." A launcher is an executable on the `PATH` of every such process, or an absolute path, and takes no arguments of its own.

A `gh` launcher for a stored account, independent of the account that `gh auth switch` makes active:

```sh
#!/bin/sh
GH_TOKEN="$(gh auth token --user <login>)" exec gh "$@"
```

- `glab` keeps one account per host: the launcher sets `GLAB_CONFIG_DIR` to a directory logged in with the other account, or `GITLAB_TOKEN`.
- Linearis takes its workspace from its token: the launcher sets `LINEAR_API_TOKEN`.

## 3. Install the skill globally

The `alassistant` skill goes in the developer's global agent configuration. `{{RUNNER_CMD}} install --with-command-skills` installs it, among the command skills; see `{{CMD}} setup guide skills`. To install it alone, install the CLI without the flag, then run `{{CMD}} skills install --skill alassistant`. Restart the agent after installation.

Without a skill, add this section to the developer's global agent instructions instead: `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.pi/agent/AGENTS.md`, `~/.gemini/AGENTS.md` or the equivalent. The user then asks the session to work with the AlignFirst Assistant.

```markdown
## AlignFirst Assistant

When the user mentions the **AlignFirst Assistant**, follow its playbook if it is already in context. Otherwise, run `{{CMD}} assistant guide` and follow it. This command relies on the host environment, which a restricted shell can block.
```

### Claude Code launch timeout

When the assistant's harness is Claude Code, recommend merging this into `~/.claude/settings.json` to allow delegated runs beyond two hours:

```json
{
  "env": {
    "BASH_MAX_TIMEOUT_MS": "86400000"
  }
}
```

Preserve existing settings and other `env` entries. If the assistant's session uses `CLAUDE_CONFIG_DIR`, use that directory's `settings.json`. This raises the Bash timeout ceiling to 24 hours. Launches still need an explicit `timeout` set to the maximum stated by the assistant's Bash tool, alongside `run_in_background`. Restart Claude Code after changing the setting.

### Paseo

When the user uses Paseo, follow `{{CMD}} setup guide paseo`.

## 4. Install Pi tools for the requested roles

The skill supplies instructions only. One package, `@alignfirst/pi-jobs`, serves both roles; it installs no skill, CLI or profile. Obtain approval before a global installation. First remove the former packages that `pi list` shows, then install it:

```sh
pi remove npm:@alignfirst/pi-background
pi remove npm:@alignfirst/pi-subagent
pi install npm:@alignfirst/pi-jobs
```

- **Pi as the assistant's harness:** its generic `background` tool runs the ordinary quoted `{{CMD}} code` command; the playbook supplies `--quiet`, a unique run identity, result retrieval and workflow decisions.
- **Pi as the agent's harness:** install it in the agent's environment. Its `subagent` tool serves isolated plan and review assignments, and under `{{CMD}} code` the agent keeps running while its background jobs run. The assistant still delegates through `{{CMD}} code`, never directly through `subagent`.

Install it once when both roles share a Pi environment. `{{CMD}} doctor` then checks it for each `pi` profile. Before installing, identify any existing extension registering `subagent` and obtain explicit approval to disable it through `pi config`. Do not overwrite the local extension or profiles, or load both implementations. Reload after installation; `/reload` cancels active jobs and subagents.

Install the current stable package and inspect its declared Pi peer and Node runtime compatibility. A Pi assistant must remain alive after acknowledging a launch; print or JSON one-shot processes do not qualify. A missing `background` capability is a setup blocker, not permission to block on bash or detach with `&`. Manual compaction or cancelled navigation can delay notices; interruption or queue clearing can lose automatic continuation. Submitted notices can survive navigation or reload, so validate current handle ownership before acting. Delivery is not exactly once, and shutdown cancels work without crash recovery. Once loaded, each tool describes its own parameters and limits.

## 5. Start the assistant

Start the assistant's harness in the project's repository and invoke `/alassistant` in Claude Code, Antigravity or Grok Build, `$alassistant` in Codex, or `/skill:alassistant` in Pi. The skill runs `alignfirst assistant guide` through the installed CLI (`{{CMD}} setup guide install`). Under Bun, Bun runs the CLI only: the coding agent keeps its own runtime, installation and authentication. Confirm skill discovery and the requested tools without changing trust or settings merely to test them.

A session can also work on other projects, and its starting directory need not be a Git repository. The user's request, the starting directory's instructions or the global ones give each project's path. The assistant stays in its starting directory and runs each command in the project's directory. There it writes work files, Git state and workspaces, never the codebase. The harness must allow a directory that holds the projects and their workspaces, typically their common parent, with `--add-dir` in Claude Code or Codex.

A dispatcher hands several tickets to assistants. Start it in the project with `{{CMD}} dispatcher run`, which supervises it in the foreground. In a terminal, outside any coding agent, the command needs `--profile <name>`. So does a Codex session: a dispatcher runs on any harness but `codex`. A closed terminal stops the run, so a long run belongs in a service, such as a systemd unit with `--profile`, or in `tmux`. `{{CMD}} dispatcher stop`, `status` and `send` control it. `{{CMD}} setup guide assistant-project` gives the `dispatcher` section it needs. `{{CMD}} dispatcher --help` gives the rest.

## Permissions

As the assistant's harness, Claude Code, Codex and Antigravity use their established elevation: request escalated permissions in Codex, disable Claude Code's sandbox for the launch when it is enabled, or run every `alignfirst` command outside Antigravity's sandbox. The developer approves those requests because the agent needs network access and writes outside the project.

Pi and its extension use ordinary OS permissions. The cwd controls discovery, not filesystem isolation. Saved project trust controls resource loading, not tool access. A profile's `skipPermissions` has no effect on Pi. The CLI prepares companions and injects project context; the generic tool only honors the command and cwd.

### Antigravity permissions

A delegated run uses Antigravity's auto mode. Its commands run first in a terminal sandbox: no network, a read-only home, and the workspace, `/tmp` and the companion directory writable.

The sandbox hides other directories, the main checkout of a linked git worktree included. From a linked worktree, `{{CMD}} code` also makes the repository's common git directory writable, so `git` commands run in the sandbox, commits included. The rest of the main checkout stays hidden.

Antigravity starts its shell in the writable directory whose path sorts first, the companion or the git directory included. The launch prompt names the working directory, and the agent runs its commands there.

Antigravity may let a command leave the sandbox, by its own evaluation. In a headless run, it refuses `npx` commands, and nothing can approve them. The installed `alignfirst` runs in the sandbox, except `sync` and the first use of a pinned release, which need the network. Through `npx`, a delegated protocol stops at its first `alignfirst` command.

Two settings let these commands run. On a trusted machine, the recommended one is `"skipPermissions": true` on the `agy` profile, which removes the sandbox:

```json
{
  "code": {
    "profiles": {
      "antigravity": { "harness": "agy", "skipPermissions": true }
    }
  }
}
```

The narrower one is an allow rule in `~/.gemini/antigravity-cli/settings.json`. After a failed sandboxed attempt, the command runs outside the sandbox:

```json
{ "permissions": { "allow": ["command(alignfirst)"] } }
```

The rule names the launcher: `alignfirst` for the installed CLI, `npx` or `bunx` without it.

The sandbox hides `/run/user/<uid>`. A version manager that links `node` there, such as fnm's multishell, leaves sandboxed runner commands without `node`. The installed CLI records the real path of its runtime, outside that directory.

The CLI never edits Antigravity's settings.

### Grok Build permissions

A delegated run uses `--permission-mode auto`: Grok evaluates tool calls without prompting. `skipPermissions: true` selects `--always-approve` and bypasses that evaluation. AlignFirst passes no sandbox profile.

In the main checkout, have the developer run `grok inspect` under the agent's effective configuration and check `Project trusted`. If the developer trusts the checkout, they can grant trust there with `grok --trust` or `/hooks-trust` in a Grok session. Trust in the main checkout covers its linked worktrees. Trust in their parent directory does not. Without saved trust, Grok skips `AGENTS.md`, project skills, project hooks and project MCP servers. AlignFirst neither checks nor grants trust at launch.

A new run in auto mode adds its companion with `--add-dir`. AlignFirst rejects sibling companions before reserving a ticket or writing a session record because Grok requires different parent directories. Put the companion under a different parent and update its registration. Resumes keep the directories from the original native session: start a new session to include a companion added later.
