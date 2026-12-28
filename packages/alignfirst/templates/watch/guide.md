# AlignFirst Watches

A watch polls an issue, an issue list, a PR/MR, a shell command, a message or a discussion. `{{CMD}} watch next` waits until a poll yields events, prints them and exits: launch it in the background, and its exit wakes you.

## Commands

```
{{CMD}} watch add github (issue <number> | pr <number> | issues [-- <gh issue list filters>]) [--repo <owner/name>] [--cli <executable>]
{{CMD}} watch add gitlab (issue <iid> | mr <iid> | issues [-- <glab issue list filters>]) [--repo <group/project>] [--cli <executable>]
{{CMD}} watch add linear (issue <id> | issues [-- <linearis issues list filters>]) [--cli <executable>]
{{CMD}} watch add command --run "<shell command>" [--judge "<condition>"]
{{CMD}} watch add (message <id> [--answer] | discussion <id> [--reads])
{{CMD}} watch list [--all] [--json]
{{CMD}} watch remove (<name>... | --all)
{{CMD}} watch next [--timeout <duration>] [--json]
```

- `add` polls once and stores the result as the baseline. It fails when the platform CLI is missing, unauthenticated or rejects the target. Run it from the project: the platform CLI runs from that directory at every poll.
- `--name <name>` names the watch. The default derives from the source, such as `github-pr-17`. Command watches are named `command`, `command-2` and so on.
- `--interval <duration>` sets the time between polls, such as `30s`, `5m` or `1h`. The minimum is `10s`; the default is `1m`, or `5m` with `--judge`.
- A list watch passes everything after `--` to the list command, so the options of `watch add` come before `--`. The watch sets the output, limit, page and repository flags itself. A list holds at most 100 issues.
- `--cli <executable>` replaces the platform's CLI (`gh`, `glab` or `linearis`) at every poll, to select the account or the workspace. Pass the launcher that the `# Tracker` section of `{{CMD}} assistant context` names, or the one that your user's or your project's instructions name.
- A command watch reports a change of its standard output. A nonzero exit is a failed poll.
- `--judge "<condition>"` makes a command watch report a change only when it meets the condition, with a one-line summary.
- The judge costs one coding-agent run per change. It decides from the previous and the new output.
- `--judge-profile <name>` and `--judge-model <model>` choose the judge's profile and model for this watch, otherwise the `watch.judge` setting does: see `{{CMD}} setup guide settings`. Without either, the judge runs the profile that a new coding session would get in the project, with its smallest model, so it follows the coding agent of the session that runs `watch next`.
- `watch next` exits `0`. Without an event before `--timeout`, or when no watch is left, it prints `No event.` (`[]` with `--json`). One `watch next` runs per owner.

{{#codingAgent}}
A watch belongs to the session that adds it. When a watch command fails with "no caller identity", pass `--owner <key>`, the same key on every command.
{{/codingAgent}}
{{#oc}}
A watch belongs to your session key, `<KEY>`: the `Session:` line of the `session_status` tool. Pass `--owner <KEY>` to every `{{CMD}} watch` command.
{{/oc}}

## Events

One line per event: `[<watch>] <type>: <summary>`.

| Watched | Event types |
| --- | --- |
| An issue | `state`, `edited` (title or description), `labels`, `assignees`, `comment` (one per comment, with its author), `reply` (a comment in a thread, with its author and its thread ID) |
| A PR/MR | `state` (merged, closed, reopened, draft, ready), `commits` (new head), `review` (author and verdict), `comment`, `reply`, `checks` (all settled, or a first failure, with counts), `mergeability` |
| An issue list | `entered`, `left` |
| A command | `changed`, with an excerpt of the added and removed lines, or the judge's summary |
| A message that you sent | `read`, `answered`, `cancelled`, `expired`, `unread`. With `--answer`, `unanswered` replaces `read`, 30 minutes after the read |
| A discussion | `message`, `closed`, and `read` with `--reads` |
| Any watch | `failing`, after 5 consecutive failed polls |

An event names what changed, without the content: read the details with the platform CLI. Your own changes, and your user's, come back as events: the CLI cannot tell who made a change.

A thread ID is the one that the platform takes to answer in the thread: the root comment on Linear, the discussion on GitLab. On Linear, the usual listing of the CLI shows the root comments only: read the replies of a thread by its ID. On a GitHub PR, a comment on the diff comes as a `review` event, and `gh pr view --comments` hides it: read it with `gh api repos/{owner}/{repo}/pulls/<number>/comments`.

## Waiting

A watch reports only what changes after `watch add`. After adding one, read the target's current state once. Handle any outcome already present (settled checks, an answer, a review, a merge or a closure), and remove the watch when its wait is over.

A message or a discussion watch differs: it reports what is already there, and removes itself, after one event for a message, at the closure for a discussion.

Launch `{{CMD}} watch next` in the background while watches remain. On each wake, handle the events, remove the watches whose wait is over, and launch `watch next` again if any remain. Polling runs only while `watch next` runs; the next call catches a change made meanwhile.

{{#codingAgent}}
{{#claude}}
In Claude Code, launch with `run_in_background` and `timeout` set to the maximum your Bash tool states. With sandboxing enabled, disable the sandbox for it: the platform CLIs need the network. Claude Code wakes you when it exits; read its output then.
{{/claude}}
{{#codex}}
In Codex with its interface, launch through your established background facility, with no time limit and escalated permissions. In headless Codex (`codex exec`), such as an agent run, background commands end with the turn: run `{{CMD}} watch next --timeout <duration>` in the foreground instead, within your command time limit, and repeat it until the wait is over.
{{/codex}}
{{#pi}}
In Pi, launch through the `background` tool, `{"action":"start","command":"{{CMD}} watch next","cwd":"<project>"}`, which needs `@alignfirst/pi-jobs` in your Pi installation. On the completion notice, read the events with `action: "output"` on the returned job ID.
{{/pi}}
{{#agy}}
In Antigravity, run every `{{CMD}}` command with `run_command` and `BypassSandbox: true`. Launch `watch next` as a background task: `IsDaemon: false` and the shortest `WaitMsBeforeAsync`. Antigravity wakes you with a system message that carries its output.
{{/agy}}
{{#grok}}
In Grok Build, launch `{{CMD}} watch next` with `run_terminal_command` and `block_until_ms: 0`. End the turn without polling. When Grok Build wakes you on exit, read the command output and handle its events.
{{/grok}}
{{/codingAgent}}
{{#oc}}
Launch through the `exec` tool with `background: true`, `timeoutSeconds: 0` and an absolute `workdir`. Write the events to a file and chain the completion wake on the same line, with `;`:

`{{CMD}} watch next --owner <KEY> > /tmp/alignfirst-watch-<KEY>.txt 2>&1 ; openclaw system event --text "alignfirst watch next finished — read its events file" --mode now --session-key <KEY>`

Read the events file and handle new events when `alignfirst watch next finished` or an exec-completion notice for `watch next` arrives. On older hosts, also check the file on a bare heartbeat while `watch next` is pending.

If nothing new needs reporting, reply only `HEARTBEAT_OK`. Do not use `process` on the `watch next` session.
{{/oc}}
