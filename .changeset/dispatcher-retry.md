---
"alignfirst": minor
---

`alignfirst dispatcher run` retries a failed turn up to three times, after 1, 5 and 15 minutes, while its assistants keep running. It names the usage limit that stopped a turn or an assistant. `alignfirst dispatcher status` shows the last turn and the awaited retry, and `alignfirst dispatcher send` starts that retry at once. An expired login, a refused launch, a turn that a signal stopped, or a failure before the first successful turn of the run ends the dispatcher at once.
