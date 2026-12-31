# @alignfirst/pi-jobs

## 0.1.3

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.

## 0.1.2

### Patch Changes

- 2db369e: Simplified the harness loop: it always pauses once its wake turns are used, and its actions no longer carry `last` and `capped`. The subagent runner is unchanged.

## 0.1.1

### Patch Changes

- 7d6f282: Updated the harness loop shared with `alignfirst`: a harness can now ask for a wake turn while other jobs still run. The subagent runner is unchanged.

## 0.1.0

### Minor Changes

- 09451b7: First release, which replaces `@alignfirst/pi-background` and `@alignfirst/pi-subagent`: one extension registers the `subagent` and `background` tools over one job registry per session. For their users, `subagent` runs one task per call, without `tasks` and `chain`, at most four children at once (a further call is refused instead of queued), and returns one flat result; child usage is recorded per model in the session's cost. `background` gained the `wait` action, which also collects jobs that ended during the run without an extra turn, a status line counting running jobs, and a readable display of results and notices. `subagent` with `background: true` runs the child as a job that the `background` actions manage. Shell jobs accept `unref`, which a `wait` without `ids` skips. The bundled profile `worker` became `default`, with the `background` tool. A child keeps running while its own jobs run, for up to ten wake turns; a child still held after them pauses, and the new actions `continue` and `steer` drive it. Requires Pi 1.8.0 or later.
