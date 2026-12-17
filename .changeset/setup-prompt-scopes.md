---
"alignfirst": minor
---

Shortened the setup prompt to "What can I set up?". `alignfirst doctor` and `alignfirst setup status` now group their output by machine and project, and skip the project part outside a Git repository. The status report marks a failed check with `error:` and checks the companion registry on the machine side. An invalid `cliVersion` no longer hides the install state.
