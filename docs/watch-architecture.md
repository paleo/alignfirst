---
title: Watch Architecture
summary: The model of `alignfirst watch`: sources, readings and events, the judge, the `watch next` loop and its records.
read_when:
  - changing `alignfirst watch`, a watch source or an event type
  - debugging a watch that misses or repeats an event
---

# Watch Architecture

A watch polls an issue, an issue list, a PR/MR or a shell command through the platform's own CLI. It also polls a message or a discussion in the assistant store. `watch next` blocks until a poll yields events, prints them and exits. A session runs it in its harness's background facility, and wakes on the exit. The watches of a dispatcher are polled by [its supervisor](dispatcher-supervisor.md) instead. `alignfirst watch --help` and `alignfirst watch --guide` are the user reference.

## Source Structure

Paths are relative to `packages/alignfirst`.

| Path | Responsibility |
| --- | --- |
| `src/watch/watch-cli.ts` | The `watch` group: arguments, owner, `add`, `list`, `remove`, `--guide`. |
| `src/watch/watch-next.ts` | The `watch next` loop, and the round it shares with the dispatcher supervisor. |
| `src/watch/watch-store.ts` | The records, and the lock path of `watch next`. |
| `src/watch/events.ts` | The readings, the snapshots, and their comparison into events. |
| `src/watch/judge.ts` | The judge of a command watch: its profile, its prompt, its verdict. |
| `src/watch/sources/` | One file per platform, the sources of the assistant store (`inbox.ts`), the dispatch by source kind, and the process runner. |
| `src/code/one-shot.ts` | `runOneShot`: one prompt through the `code` engine, with restricted tools. |
| `templates/watch/guide.md` | The guide. |

## Readings, Snapshots and Events

```mermaid
flowchart LR
  CLI[Platform CLI or sh -c] -->|JSON or text| Source[sources/*.ts]
  Source -->|Reading| Compare[compareReading]
  Snapshot[Stored snapshot] --> Compare
  Compare -->|events| Pending[Pending events of the record]
  Compare -->|next snapshot| Snapshot
```

A source maps the output of its CLI to one of four readings: an issue, a PR/MR, a list or a command output. The readings are the only boundary between the platforms and the rest: `compareReading` is pure and knows no platform. A new platform adds a file under `src/watch/sources/` and reuses the readings.

A snapshot holds what the next comparison needs, never the full content of an issue or a PR/MR. Likewise, a platform event names what changed, never the body: the session reads the details with the platform CLI. A command watch's `changed` event carries a bounded excerpt of the added, then the removed lines, or the judge's summary.

Any failure of the CLI, of its output or of the judge is a failed poll, which keeps the snapshot. A source makes an exception where it can still give a true reading with less detail.

A platform CLI runs from the directory where `watch add` ran, with the environment of the process that polls. That process may have another active account than the session that added the watch. `--cli` therefore takes a launcher that pins the account or the workspace. The record holds the launcher's name, never a token.

### Messages and Discussions

Two sources read the [inbox](assistant-messages.md) of the assistant store, each with a reading of its own. They run no CLI, so the directory of `watch add` and `--cli` do not concern them.

A comparison may state that its source has nothing more to report (`Comparison.ended`). The record is then polled no more, and it is removed once its events are delivered. A message watch ends with its one event and a discussion watch at the closure, so no session has to remove them. `watch add` adds no watch that would end at its first poll: it prints the state.

### Threads

A comment that answers in a thread carries the ID of that thread, and yields `reply` in place of `comment`. The ID is the one that the platform takes to answer there: the root comment on Linear, the discussion on GitLab. A GitHub issue has no thread.

The GitLab REST notes name no thread. When a poll reads new notes, compared with the snapshot, the source asks for their discussions in one GraphQL call, `glab api graphql`, by note ID. A note that is not the first of its discussion is a reply. The query needs GitLab 15.9 or later, and gitlab.com refuses it for more than about 40 notes.

REST stays the only source of the notes, their IDs and their times. The GraphQL call runs after every REST call of the poll, for 5 seconds at most. When it fails or does not name a note, or when the deadline of `watch next` or the end of the dispatcher supervisor cuts it, the poll still succeeds and the reply yields `comment`.

## The Judge

A command watch added with `--judge` reports a changed output only when a one-shot coding agent finds that the change meets the condition. The judge runs only when the output differs from the snapshot, so each change costs one run.

The prompt carries untrusted command output. `runOneShot` therefore runs the agent with `RunConfig.restrictTools`: as few tools as each harness reliably allows. It also turns `skipPermissions` off and passes no extra directory, whatever the profile sets for a normal launch. The judge runs in the process of `watch next` or of the dispatcher supervisor, which handles its own termination signals and aborts the run: `callerHandlesSignals` keeps the engine from handling them and exiting the process. Each adapter, under `src/harness/`, sets its own flags. What remains:

| Harness | What remains |
| --- | --- |
| Claude Code | Managed hooks. |
| Pi | Nothing. |
| Codex | Its other tools, such as `apply_patch`, sub-agents, image generation and the ChatGPT Apps connectors, and the MCP servers and trusted hooks of its configuration. |
| Antigravity | The tools outside its denied actions, such as `search_web`, sub-agents and `send_message`, and the hooks of `~/.gemini/config/hooks.json` and `<workspace>/.agents/hooks.json`. |
| Grok Build | Its other tools and hooks. The deny rules block MCP tool calls, but Grok can still start local servers or connect to remote servers at startup. |

| Verdict | Event | Snapshot |
| --- | --- | --- |
| Yes | One `changed` event, with the judge's summary | Advances |
| No | None | Advances, so the same output costs no second run |
| Failed run, or no verdict | None: a failed poll, under the `failing` rule | Stays, so the next poll judges the change again |

## `watch next`

One `watch next` runs per owner, under a pid lock. It opens an activity record of kind `watch` (see [the live registry](assistant-runs.md#live-registry)). Each round reads the records again, so a watch added or removed meanwhile counts.

```mermaid
flowchart TD
  Read[Read the owner's records] --> Poll[Poll the due watches, concurrently]
  Poll --> Write[Write each record once: snapshot and new pending events, or the failure count]
  Write --> Print[Read the records again, print every pending event]
  Print -->|events printed| Clear[Clear the pending events, exit 0]
  Print -->|none| Sleep[Sleep until the next due time]
  Sleep --> Read
  Print -->|deadline, or no watch left| None[Print No event., exit 0]
```

Events stay pending until the output has accepted them. A call killed between the two writes, or whose output fails, leaves them in the records. The next call prints them in its first round.

The dispatcher supervisor holds the same lock and runs the same rounds, for as long as it lives. Its delivery differs: `takePendingEvents` passes the events to the assistant store, then clears them. They wait there for the next turn.

The `--timeout` deadline and a termination signal abort the running polls alike. They kill a source's process group and a judge's agent. A poll whose reading they cut writes nothing.

## Records

A record is `watches/<owner>/<name>.json` in the [AlignFirst home](alignfirst-home.md), the owner key percent-encoded. The locks of `watch next` lie in `watches/.locks/`. `src/assistant/tree.ts` counts the records of an owner.

The commands and `watch next` write the same records without a shared lock. A write after a poll first checks that the record on disk keeps its `id`. A watch removed during a poll, or added again under its name, stays as the user left it.

## The Guide

`watch --guide` renders `templates/watch/guide.md` through the block renderer of the assistant guide, with the platform and the harness of the caller. A delegated agent reads it without the delegation guide, so the partial of each harness, `templates/harness/<id>/watch-next.md`, states its background facility in full. A test bounds each render to 6,000 characters (`test/watch/watch-cli.test.ts`).
