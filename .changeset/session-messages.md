---
"alignfirst": minor
---

Added messages between sessions: with `alignfirst message`, dispatchers, assistants and coding agents send each other messages and discuss, and a watch follows a message or a discussion. `alignfirst assistant awareness` prints the quota warnings and the new messages of an assistant. The root setting `awareness` enables these checks and replaces `code.quotaCheck`. A coding agent on Pi is now woken at each ended job, without a cap of wake turns. The assistant store has a new format, which an earlier release on the same machine cannot use: after the update, a background one included, restart the running dispatchers, which otherwise fail at their next turn. The `dispatcher` and `feedback` commands also fail in a project that pins an earlier release, and after a return to one. A coding agent started by an earlier release gets a new address when it is resumed: reach its former watches with `--owner <harness>:<session id>`.
