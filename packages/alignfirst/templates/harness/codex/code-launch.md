### Your harness: Codex

Use your established background-execution facility with no time limit, and request escalated permissions for `{{CMD}} code`. Retain the initial `Session file: <path>` control line.

In Codex, a completion bridge wakes the session. Where none is configured, the report waits for the user's next message: at the start of each later user turn, before anything else, run `{{CMD}} code status <session-file> --result` for every pending run, and report the ones that finished.
