# Install the Skills

`{{RUNNER_CMD}} install --with-skills` installs the CLI and the default skills; see `{{CMD}} setup guide install`. The skills call the installed CLI. Without it, install the `npx` variant; see "Variants". For a skills-only request, install the CLI and the skills, and leave the project unchanged. Configure the project only when the user also wants the repository to adopt AlignFirst (`{{CMD}} setup guide protocols`).

When preparing a project for an assistant, skip the skills and the global bootstrap line; see `{{CMD}} setup guide assistant-project`.

## The skills

The default set holds the nine command skills, `alassistant` and `aldispatcher`:

- `alspec`, `alplan`, `al`, `almerge`, `alreview` and `aldescription` select one protocol each.
- `alcatchup` loads the ticket history. `alcatchupaad` and `alcatchupspec` load it before starting AAD or a specification.
- `alassistant` turns the session into the AlignFirst Assistant, which delegates coding to agent sessions.
- `aldispatcher` starts the session as a dispatcher, which hands tickets to assistants.

Two optional skills are installed only when named:

- `alignfirst` lets the agent recognize a protocol named in prose. Install it when the user wants that recognition in repositories without the `alignfirst context` bootstrap section. Where that section exists, the skill is unnecessary.
- `paseo-alignfirst-workspace` drives the Paseo lifecycle; see `{{CMD}} setup guide paseo`.

The command skills keep `disable-model-invocation: true`: only a human invokes them. Humans type `/name` in Claude Code, Antigravity and Grok Build, `$name` in Codex, and `/skill:name` in Pi, such as `/skill:alspec`. Skills reuse the guides already in context, and each named guide includes the ticket directory and work-file rules.

## Snyk findings

On skills.sh, Snyk flags the skills of the `npx` variant because each one runs an unpinned package through `npx -y`. The finding is expected: a skill is a stub, and its instructions come from the npm package. GitHub Actions builds and signs every stable release, and npm certifies the source commit it was built from, so anyone can audit the exact code of a release. The Provenance box of its npm page shows it. Provenance proves where the package comes from and covers the AlignFirst tarballs only; preview versions carry none. A pin fixes the release that runs, so the user chooses when to update; see `{{CMD}} setup guide pin`.

## Availability

The `{{CMD}} setup status` report's global skills line shows what is installed on disk. The session's skill list shows what is available in this session: a name missing from the list is unavailable here, even when it is on disk. When the host exposes no list, availability is unknown. This check needs no filesystem scan and no installer.

## Install, update and remove

The CLI manages the skills globally only, with the text shipped in its running release. Each skill lives in `~/.agents/skills/<name>/`. Each Claude directory gets a relative symlink to it in its `skills/` directory: `~/.claude`, `CLAUDE_CONFIG_DIR`, and the directory of each `claude` profile of `code.profiles` (`{{CMD}} setup guide settings`). A relative `CLAUDE_CONFIG_DIR` is ignored: set an absolute path. Codex, Pi, Grok Build, and the Antigravity App and CLI read `~/.agents/skills/` without links. The user of another agent, such as the standalone Antigravity IDE, points it to `~/.agents/skills/`, or keeps `npx skills`; see "Another skill manager".

With the user's approval, run `{{CMD}} skills install` or `{{CMD}} skills install --commands` to install all eleven default commands. `--commands` takes no value. Add one `--skill <name>` per named skill; positional names still work and can be combined with `--skill`. When given names without `--commands`, `install` selects only those names. It also refreshes every installed skill and repairs the links. It requires the installed CLI.

`{{CMD}} skills update` refreshes installed skills and repairs their links. It adds no skills and fetches nothing. If no command skill is installed, it suggests installing them. For the CLI updater and the machine-pin exception, see `{{CMD}} setup guide install`.

The skills follow the release that a global `alignfirst` call runs: `cliVersion` of `~/.alignfirst/settings.json`, else the default release. A project pin never applies. From another release, such as an `npx` call of another version, `skills update` skips the skills and exits 0, since `update` runs it as a step; `skills install` fails.

`{{CMD}} skills remove <name>…` removes the named skills and their links; `--all` removes every installed one. `{{CMD}} uninstall` removes them too.

Each operation prints a report: each skill with its outcome and folder, each Claude directory with its links, and each skipped item with its reason. A folder deleted to make room for a link is named. Restart the agents after a change.

When a skill directory refuses the write, report it once and continue without the skills. Never fall back to another location. The `skills` commands then fail; `install`, `update` and `uninstall` warn and complete. On an OpenClaw host of the AlignFirst Assistant, the service account's skill directories are admin-owned and locked, by design.

## Another skill manager

`"manageSkills": false` in `~/.alignfirst/settings.json` hands the skills to another tool. AlignFirst then leaves them unchanged: `install`, `update`, `uninstall` and `skills update` skip them, and `skills install` and `skills remove` fail. No command writes the key; remove it to let AlignFirst manage the skills again.

`npx skills` tracks what it installed in its lock: `$XDG_STATE_HOME/skills/.skill-lock.json` when `XDG_STATE_HOME` is set, else `~/.agents/.skill-lock.json`. If the lock tracks a managed name, AlignFirst leaves the skills and lock unchanged. `{{CMD}} doctor` and `{{CMD}} setup status` report the conflict. `skills install` and `skills remove` fail with the same migration advice.

To let AlignFirst manage the skills, review the two commands in the diagnostic with the user and obtain approval before running them. For example, if the lock tracks a default skill and both optional skills from `paleo/alignfirst`:

```sh
{{SKILLS}} remove --global --yes paleo/alignfirst
{{CMD}} skills install --commands --skill alignfirst --skill paseo-alignfirst-workspace
```

The removal uses `paleo/alignfirst` only when a conflicting skill comes from that source. The positional source removes every skill from it, including `alignfirst-openclaw-setup` if installed. AlignFirst does not reinstall that skill. The diagnostic lists remaining conflicting skills by name for removal; the install replaces those skills too. It also lists the former `aligndev` for removal if the lock tracks it and the source does not cover it.

Use the install command in the diagnostic. It selects the default set if any default skill was tracked or requested, and names only the optional skills tracked or requested. For defaults alone it uses bare `skills install`; for optional skills alone it omits `--commands`.

To keep `npx skills`, obtain approval to set `"manageSkills": false` instead. After a migration, ignore the `--discover` tip in `npx skills update` for these skills: installing them again through `npx skills` brings back the conflict.

## Variants

The skills above, except `paseo-alignfirst-workspace`, exist in two variants under the same names. `paseo-alignfirst-workspace` exists in the default variant only.

| Variant | Runs | Installed by |
| --- | --- | --- |
| Default | The installed `alignfirst` | The CLI |
| `npx` | `npx -y alignfirst`, with Node.js or Bun | `npx skills`, from `https://github.com/paleo/alignfirst/tree/main/skills-variants/npx` |

The `npx` variant serves a host without the installed CLI, such as native Windows. Each of its skills ends with the line that adapts it to Bun. With the user's approval, install it globally:

```sh
{{NPX_SKILLS_INSTALL}}
```

`--agent universal` writes each skill to `~/.agents/skills/`, which Codex, Pi, Grok Build, and the Antigravity App and CLI read, and `--agent claude-code` links it into `~/.claude/skills/`. Update the variant with `{{SKILLS}} update --global --yes --source paleo/alignfirst`. Remove one skill with `{{SKILLS}} remove --global <skill-name> --yes`.

## Antigravity

The Antigravity App and CLI also read the shared `~/.agents/skills/`. Most commands of the default variant run in Antigravity's sandbox; every command of the `npx` variant must leave it. An interactive session asks the developer when Antigravity's own evaluation refuses a command. See "Antigravity permissions" in `{{CMD}} setup guide coding-agent-assistant`.

## Pi

Pi discovers the global `~/.agents/skills/`, where the CLI writes. It also discovers `<agent-dir>/skills`, by default `~/.pi/agent/skills`; `PI_CODING_AGENT_DIR` replaces the agent directory. Target layouts can change: confirm them in the current help or source when upgrading. Stock Pi invokes `/skill:alspec`, not `/alspec`.

`{{CMD}} doctor` states who manages the skills: AlignFirst, another tool under `manageSkills: false`, or both in conflict. When AlignFirst manages them, it compares each installed skill with the text of the running release, checks the links of each Claude directory, and warns about a missing command skill, or about the absence of all of them. Each warning names the command that fixes it. Without the installed CLI, or when AlignFirst leaves the skills to another tool, `doctor` checks the global skill roots in order. It keeps the first installation found and deduplicates canonical roots. It reports missing command skills once any is installed, and warns about old or unknown versions. The `PI_CODING_AGENT_DIR` override accepts `~`, `~/`, absolute or relative paths and native file URLs. An empty override selects the default. A nonempty path keeps its whitespace and expands neither variables nor `~otheruser`. The check also excludes ancestor resources.

A skill alone supplies no executable Pi tools. Preserve duplicate-tool audits and the native trust and permission policies.

### Optional Pi subagents

For a direct AlignFirst user who requests isolated plan or review delegation, offer `@alignfirst/pi-jobs` as a separate executable capability: it provides the `subagent` and `background` tools. Without a subagent tool, the protocols keep their host-neutral fallback. A skills-only request installs no extensions. First remove the former packages that `pi list` shows, then install it:

```sh
pi remove npm:@alignfirst/pi-background
pi remove npm:@alignfirst/pi-subagent
pi install npm:@alignfirst/pi-jobs
```

Before replacing an existing local `subagent` extension, obtain approval and disable it explicitly with `pi config`. Keep its profiles, and never load both tools. `/reload` cancels active subagents and background jobs.

Install the current stable package and inspect its declared Pi peer and Node runtime compatibility. It preserves Pi's normal project-trust discovery, without forced approval. Once loaded, the `subagent` tool describes its own parameters and limits.
