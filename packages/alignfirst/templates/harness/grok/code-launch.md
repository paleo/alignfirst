### Your harness: Grok Build

Launch `{{CMD}} code … --quiet` with `run_terminal_command` and `block_until_ms: 0`. Retain the `Session file: <path>` line when it appears. If launch returns only a task ID, keep it and read that task's output on wake to recover the path. If the launch failed before printing a path, report that failure.

Grok Build wakes you on exit.
