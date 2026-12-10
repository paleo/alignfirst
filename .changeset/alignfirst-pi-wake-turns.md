---
"alignfirst": minor
---

`alignfirst code` runs a Pi coding agent in RPC mode: with `@alignfirst/pi-jobs` loaded, the agent keeps running while its background jobs run, for up to ten wake turns. A run that still holds work after the last one succeeds with the exit reason `wake_cap`. The setup guides now install `@alignfirst/pi-jobs`, which replaces `@alignfirst/pi-background` and `@alignfirst/pi-subagent`.
