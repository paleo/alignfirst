# Install the Skills

The skills call the installed CLI, so its installation comes first: `{{CMD}} setup guide install`. Without it, install the `npx` variant; see "Variants". For a skills-only request, install the CLI and the skills, and leave the project unchanged. Configure the project only when the user also wants the repository to adopt AlignFirst (`{{CMD}} setup guide protocols`).

When preparing a project for an assistant, skip the skills and the global bootstrap line; see `{{CMD}} setup guide assistant-project`.

## The skills

- `alspec`, `alplan`, `al`, `almerge`, `alreview` and `aldescription` select one protocol each.
- `alcatchup` loads the ticket history. `alcatchupaad` and `alcatchupspec` load it before starting AAD or a specification.
- `alassistant` turns the session into the AlignFirst Assistant, which delegates coding to agent sessions. Install it with the command skills by default. Omit `--skill alassistant` only when the user declines it.
- `aldispatcher` starts the session as a dispatcher, which hands tickets to assistants. It installs with the command skills by default.
- `alignfirst`, optional, lets the agent recognize a protocol named in prose. Add `--skill alignfirst` when the user wants that recognition in repositories without the `alignfirst context` bootstrap section. Where that section exists, the skill is unnecessary.
- `paseo-alignfirst-workspace`, optional, drives the Paseo lifecycle; see `{{CMD}} setup guide paseo`.

The command skills keep `disable-model-invocation: true`: only a human invokes them. Humans type `/name` in Claude Code and Antigravity, `$name` in Codex, and `/skill:name` in Pi, such as `/skill:alspec`. Skills reuse the guides already in context, and each named guide includes the ticket directory and work-file rules.

## Snyk findings

On skills.sh, Snyk flags the skills of the `npx` variant because each one runs an unpinned package through `npx -y`. The finding is expected: a skill is a stub, and its instructions come from the npm package. GitHub Actions builds and signs every stable release, and npm certifies the source commit it was built from, so anyone can audit the exact code of a release. The Provenance box of its npm page shows it. Provenance proves where the package comes from and covers the AlignFirst tarballs only; preview versions carry none. A pin fixes the release that runs, so the user chooses when to update; see `{{CMD}} setup guide pin`.

## Availability

The `{{CMD}} setup status` report's global skills line shows what is installed on disk. The session's skill list shows what is available in this session: a name missing from the list is unavailable here, even when it is on disk. When the host exposes no list, availability is unknown. This check needs no filesystem scan and no installer.

## Install

The skills are installed globally only. With the user's approval, run:

```sh
{{SKILLS_INSTALL}}
```

This command installs the default variant; see "Variants". Replace `<host>` with the user's coding host: `claude-code`, `codex`, `pi` or `antigravity-cli`. Repeat `--agent` for several hosts, as in `--agent claude-code --agent codex`. To list the package's skills without installing them:

```sh
{{SKILLS}} add https://github.com/paleo/alignfirst --list </dev/null
```

When a global installation fails for lack of write access, report it once and continue without the skills. Never fall back to another location. On an OpenClaw host of the AlignFirst Assistant, the service account's skill directories are admin-owned and locked, by design.

Restart the target agent after installation. Update the skills with `{{SKILLS}} update --global --yes --source paleo/alignfirst`. Remove one with `{{SKILLS}} remove --global <skill-name> --yes`.

## Variants

The skills above, except `paseo-alignfirst-workspace`, exist in two variants under the same names. `paseo-alignfirst-workspace` comes from the default source only.

| Variant | Runs | Source |
| --- | --- | --- |
| Default | The installed `alignfirst` | `https://github.com/paleo/alignfirst` |
| `npx` | `npx -y alignfirst`, with Node.js or Bun | `https://github.com/paleo/alignfirst/tree/main/skills-variants/npx` |

The `npx` variant needs no installation, such as on native Windows. Each of its skills ends with the line that adapts it to Bun. To install it, run the install command with its source in place of the default one.

## Antigravity

Antigravity also reads the shared `~/.agents/skills/`. Most commands of the default variant run in Antigravity's sandbox; every command of the `npx` variant must leave it. An interactive session asks the developer when Antigravity's own evaluation refuses a command. See "Antigravity permissions" in `{{CMD}} setup guide coding-agent-assistant`.

## Pi

Pi discovers the global `~/.agents/skills/`, where the installer writes. It also discovers `<agent-dir>/skills`, by default `~/.pi/agent/skills`; `PI_CODING_AGENT_DIR` replaces the agent directory. Target layouts can change: confirm them in the current help or source when upgrading. Stock Pi invokes `/skill:alspec`, not `/alspec`.

`{{CMD}} doctor` checks the global skill roots in order. It keeps the first installation found and deduplicates canonical roots. It reports missing command skills once any is installed, and warns about old or unknown versions. The `PI_CODING_AGENT_DIR` override accepts `~`, `~/`, absolute or relative paths and native file URLs. An empty override selects the default. A nonempty path keeps its whitespace and expands neither variables nor `~otheruser`. The check also excludes ancestor resources.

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
