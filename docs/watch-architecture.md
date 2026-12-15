---
title: Watch Architecture
summary: How `alignfirst watch` works internally — sources and normalized readings, snapshots and events, the judge of a command watch, the `watch next` loop, and storage.
read_when:
  - changing `alignfirst watch` or its guide
  - adding a watch source or an event type
  - changing how a platform CLI output maps to events
  - debugging a watch that misses or repeats an event
  - changing the judge of a command watch or its one-shot agent run
---

# Watch Architecture

A watch polls an issue, an issue list, a PR/MR or a shell command through the platform's own CLI. `watch next` blocks until a poll yields events, prints them and exits, so a session waits in its harness's background facility and wakes on the exit. `alignfirst watch --help` and `alignfirst watch --guide` are the user reference; this document covers what they leave out.

## Source Structure

Paths are relative to `packages/alignfirst`.

| Path | Responsibility |
| --- | --- |
| `src/watch/watch-cli.ts` | The `watch` group: arguments, owner, `add`, `list`, `remove`, `--guide`. |
| `src/watch/watch-next.ts` | The `watch next` loop: lock, activity record, rounds, pending events, signals. |
| `src/watch/watch-store.ts` | The records under `<home>/.alignfirst/watches/`, and `listWatches`. |
| `src/watch/events.ts` | Pure comparison of a snapshot with a reading: the events and the next snapshot. |
| `src/watch/judge.ts` | The judge of a command watch: its profile and model, its prompt and the reading of its verdict. |
| `src/code/one-shot.ts` | `runOneShot`: one prompt through the `code` engine, with restricted tools and without a session file. |
| `src/watch/sources/read-source.ts` | Dispatch by source kind, the reserved list filters, and the `command` source. |
| `src/watch/sources/github.ts`, `gitlab.ts`, `linear.ts` | One platform each: its commands and the mapping of its JSON to a reading. |
| `src/watch/sources/run-cli.ts` | The shared process runner. |
| `templates/watch/guide.md` | The guide, rendered by the block renderer of the assistant guide. |

## Sources and Readings

Every poll runs the platform CLI with `spawn`, from the directory where `watch add` ran, with the caller's environment, a 60-second timeout, a limit of 1 MiB per output stream, counted in bytes, and the abort signal of `watch next`. Stdin is closed. The CLI leads its own process group, which receives `SIGKILL` when the CLI ends, times out or is aborted, so no subprocess outlives the poll. A nonzero exit, a timeout, an overflow, an output that does not parse or a field of the wrong type is a failed poll; its message carries the CLI's whole stderr on one line, cut at 500 characters. A missing executable names the CLI.

| Watched | Command |
| --- | --- |
| GitHub issue | `gh issue view <n> --json state,stateReason,title,body,labels,assignees,comments` |
| GitHub PR | `gh pr view <n> --json state,isDraft,headRefOid,mergeable,reviews,comments,statusCheckRollup` |
| GitHub list | `gh issue list <filters> --json number,title --limit 101` |
| GitLab issue | `glab api projects/<p>/issues/<iid>` and its `/notes?sort=desc&per_page=100` |
| GitLab MR | `glab api projects/<p>/merge_requests/<iid>`, its notes, `/approvals`, `/reviewers`, and `projects/<p>/pipelines/<id>/jobs?per_page=100` for the head pipeline |
| GitLab list | `glab issue list <filters> --output json --per-page 100` |
| Linear issue | `<cli> issues read <id> --with-comments` |
| Linear list | `<cli> issues list <filters> --limit 100` |
| Command | `sh -c <run>` |

`gh`, `glab` and `linearis` are the defaults of the `cli` field, which `--cli <executable>` replaces on any platform source: every poll runs it, without a shell or arguments, from the watch's directory and with the environment of `watch next`. A launcher there pins the account or the workspace, whatever the active account and the environment of the session that polls. The record holds only its name, never a token. `--repo` is appended to the `gh` commands and to `glab issue list`. For `glab api`, `<p>` is the encoded `--repo`, else `:fullpath`, which `glab api` replaces with the project of the directory's repository. `watch add` rejects a list filter that sets what the CLI appends: the output, the limit, the page or the repository.

A list holds at most 100 entries. A fuller list is a failed poll: 101 entries on GitHub, a full page of 100 on GitLab, `pageInfo.hasNextPage` on Linear.

Each source maps its JSON to one of four readings (`src/watch/events.ts`):

- **Issue** — a display state, the title, the description, labels, assignees and comments. GitHub's state reads `closed (completed)`; Linear's is its status name, or `Trashed` or `Archived` for an issue moved there, which `issues read` still returns. A GitLab system note is not a comment.
- **PR/MR** — `open`, `draft`, `merged` or `closed`, the head commit, the conflict, the check counts, the latest verdict of each reviewer, and comments.
- **List** — identifier and title per entry: `#12`, `group/project#12` or `ABC-12`. A GitLab entry carries its full reference, since a group list repeats IIDs across projects.
- **Output** — the command's standard output.

A PR/MR's check counts follow these rules:

- **GitHub** — a `CheckRun` is pending until `COMPLETED`, then failed on `FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED` or `STARTUP_FAILURE`. A `StatusContext` is pending on `PENDING` or `EXPECTED`, failed on `FAILURE` or `ERROR`.
- **GitLab** — the jobs of the head pipeline. `success`, `skipped`, `manual` and a failure allowed to fail pass; `failed` and `canceled` fail; the rest is pending.

The conflict is absent while the platform computes it: GitHub's `UNKNOWN`, GitLab's `detailed_merge_status` of `checking`, `unchecked` or `preparing`. A GitHub review carries its submission time; a pending review, the viewer's draft, is skipped. On GitLab, an approver gives `approved`, and a reviewer whose state is `requested_changes` or `reviewed` gives that verdict.

## Snapshots and Events

A snapshot holds what the next comparison needs: the state, title, a hash of the description, labels and assignees, the newest comment time and the IDs of the comments at that time, the latest review of each author, the head, the last known conflict, the check counts of the head, the list entries, or the command output. `watch add` stores the snapshot of a first reading, its events dropped.

`compareReading` returns the events and the next snapshot. Beyond the event table of the guide:

- A comment is new when its creation time, an ISO string compared as text, is later than the snapshot's newest, or equal to it under an ID the snapshot lacks: times have a whole-second precision. The platform's comment ID is GitHub's `id`, GitLab's note `id` and Linear's comment `id`.
- A review event fires when an author's verdict or time differs from the snapshot's.
- A new head resets the check counts: the new head's checks count from zero.
- `checks` fires once when the checks settle: nothing pending, at least one check. Otherwise it fires when `failed` leaves zero.
- `mergeability` fires only between two known values. An absent conflict keeps the previous one.
- `changed` excerpts the added, then the removed lines, at most 10 lines and 1,000 characters, on one line.
- `failing` fires when the count of consecutive failed polls reaches exactly 5. A successful poll resets the count. A failed poll keeps the snapshot.

A summary names what changed, never the content: a comment event names its author, an `edited` event the field.

## The Judge

A command watch added with `--judge "<condition>"` stores the condition in `judge`, and its default interval is `5m`. `--judge-profile <name>`, with an optional `--judge-model <model>`, is stored in `judgeChoice`; a watch added without it stores none. `watch add` first resolves the judge's profile and model, and adds nothing when they do not resolve. It warns when the judge runs on Codex, Antigravity or Grok Build because those harnesses keep some tools and hooks and can start configured MCP servers. The warning does not restrict profile selection. In `watch next`, the judge runs only when the output differs from the snapshot; `watch add` stores its baseline unjudged.

`resolveJudgeProfile` (`judge.ts`) chooses the profile and the model, in this order:

1. The watch's `judgeChoice`, whichever session runs `watch next`.
2. The `watch.judge` setting, read again at each judgment, so a change applies to the watches that store no choice. A judgment fails when the settings file has turned invalid since `watch next` started: the file then yields no profile, and the resolution would fall through to the next step.
3. The effective profile of a new session without `--profile`, for the project of the watch's directory.

A chosen profile is a named reference: a missing, disabled or `openclaw` profile fails, as for `--profile`. A chosen model must be one of the profile's `resolveModels`. Without a chosen model, the judge runs the last name of `resolveModels`, the smallest; without a list, the profile's `defaultModel`; without one, the agent's native default. Aliases and `{latest}` selectors resolve as for `code new`.

`runOneShot` (`src/code/one-shot.ts`) runs the judge as a coding-agent session of the `agent` role:

- **Tools** — `RunConfig.restrictTools`: as few as the harness reliably allows, since the prompt carries untrusted command output. The profile's `skipPermissions` is ignored.
- **Stop** — `RunConfig.signal`: its abort kills the agent's process group, and the run fails.
- **Effort** — the profile's default.
- **Run** — quiet, its transcript discarded, without a session file, a ticket, additional directories or an activity record. The `watch next` record covers it.

Each harness restricts its tools with its own flags:

| Harness | Flags | What remains |
| --- | --- | --- |
| Claude Code | `--tools "" --strict-mcp-config --settings '{"disableAllHooks":true}'` | Managed hooks. The setting stops the hooks of the user, the project and the plugins, and keeps the login and provider settings. |
| Pi | `--no-tools --no-extensions --no-skills --no-mcp` | Nothing. |
| Codex | `--sandbox read-only --disable shell_tool --disable unified_exec --ephemeral --skip-git-repo-check` | Its other tools, such as `apply_patch`, sub-agents, image generation and the ChatGPT Apps connectors, and the MCP servers and trusted hooks of its configuration. |
| Antigravity | `--settings` that denies `command(*)`, `read_file(*)`, `write_file(*)`, `read_url(*)`, `execute_url(*)`, `download_url(*)` and `mcp(*)` | The tools outside these actions, such as `search_web`, sub-agents and `send_message`, and the hooks of `~/.gemini/config/hooks.json` and `<workspace>/.agents/hooks.json`. |
| Grok Build | `--permission-mode auto --no-subagents --disable-web-search --no-memory`, with separate `--deny` rules for `Bash`, `Read`, `Edit`, `Write`, `Grep`, `WebFetch` and `MCPTool` | Other tools and hooks. The deny rules block MCP tool calls, but Grok can still start local servers or connect to remote servers at startup. |

Without a shell or writes, the Codex repository check protects nothing, so `--skip-git-repo-check` lets a watch judge from any directory. The restrictions for Codex, Antigravity and Grok Build leave some tools available. The other Codex feature flags stay out: the list changes with each release. `--ignore-user-config` stays out too: it drops the provider and model settings that a run may need.

The prompt carries the condition, the previous output and the new output. Each output above 8,000 characters keeps its first and last 4,000, with a line that states the cut. It asks for a verdict from the text alone, without any tool, in two lines:

```text
VERDICT: yes
SUMMARY: <one line>
```

The verdict reads with one anchored match per line, anywhere in the final response. Three outcomes follow:

- **Yes** — one `changed` event whose summary is the judge's, and the snapshot advances.
- **No** — no event, and the snapshot advances, so the same output costs no second run.
- **Failure** — a failed run or a response without both lines is a failed poll. The snapshot stays, so the next poll judges the change again, and the `failing` rule applies. The failure message keeps the first line of the run's result.

## `watch next`

1. It fails when the owner has no watch, then takes a pid lock, `watches/.locks/<owner directory name>`. A second call of the owner fails with the holder's pid.
2. It opens an activity record of kind `watch` (see [the live registry](assistant-architecture.md#live-registry)).
3. Each round reads the owner's records from the disk, so a watch added or removed meanwhile counts. The first round polls every watch; a later one, each watch whose `polledAt + intervalMs` has passed. Polls of one round run concurrently.
4. Each polled watch gets one write: the new snapshot with its events appended to `pending`, or the incremented failure count. The round then prints every pending event, those an earlier call left included, and clears them with a second write once the output has accepted them. A call killed between the two writes, or whose output fails, leaves the events pending; the next call prints them with its first round.
5. It exits `0` after the first round that printed an event. Otherwise it sleeps until the next due time, at most 10 seconds, so that a new watch counts without waiting for a long interval. At the `--timeout` deadline, or when no watch is left, it prints `No event.` or `[]`.

The `--timeout` deadline aborts the polls still running, through the signal that a termination uses: a source's process group and a judge's agent are killed. An aborted poll writes nothing. After its polls, a round reads the records again and prints their pending events, so a watch removed or replaced meanwhile prints as the disk holds it. A timer holds at most 2³¹−1 ms: a later deadline re-arms it.

The pending events clear once the output has flushed them. A failed write, such as `EPIPE` from a closed reader, fails the call with exit code `1` and keeps them. The entry point, `bin/alignfirst.mjs`, handles `EPIPE` on the process's own streams once, so a closed reader never crashes the CLI. A caller of `main` that supplies its own stream handles its errors.

The lock and the activity record are released on every exit path. `SIGINT`, `SIGTERM` and `SIGHUP` abort the running polls, release them, and exit with `128` plus the signal number. A running judge stops with them: the abort kills its process group.

## Storage

A record is `<home>/.alignfirst/watches/<owner>/<name>.json`, written through `writeFileAtomically` with mode `0600`; the directories are created `0700`, since records hold command outputs. The owner directory holds only records: `watch remove` removes it with the last one. The `watch next` locks lie in `watches/.locks/`, whose name no encoded owner takes. The owner directory is the owner key percent-encoded with `encodeURIComponent`, a leading `.` written `%2E`, so no key leaves `watches/`; `list --all` decodes it. Every watch command resolves its owner through `resolveOwner`, which refuses a key longer than 200 characters once encoded: the lock's staging name, `<owner>.<uuid>.tmp`, must fit a 255-byte file name. A name matches `^[A-Za-z0-9][A-Za-z0-9._-]*$`.

The record holds an `id` drawn at creation, the owner, the name, the source (a union on `kind`: the target and filters, `repo`, `cli` or `run`), the directory, the interval, the judge condition (null without `--judge`), the judge's `judgeChoice` when `watch add` received one, the snapshot, the pending events, the consecutive failure count, and the creation and last-poll times. A write that follows a poll first checks that the record on disk still has its `id`, so a watch removed, or removed and added again under its name, during `watch next` stays as the user left it. `listWatches(home, owner)` reads an owner's records; the assistant tree counts them.

## The Guide

`templates/watch/guide.md` renders through `renderTemplate` (`src/assistant/guide/render-template.ts`), with the platform and the harness of `resolveAssistantHarness` and no surface. It carries the platform and harness blocks of the assistant guide, and `{{CMD}}`. A delegated agent reads it without the delegation guide, so each harness block states its background facility in full. Its render stays under 6,000 characters, which `test/watch/watch-cli.test.ts` checks.
