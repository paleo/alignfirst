---
"alignfirst": minor
---

`alignfirst dispatcher run` retries a failed turn up to three times, after 1, 5 and 15 minutes, while its assistants keep running. It waits out a usage limit, for up to 35 days, and its dispatcher then resumes the assistants that the limit stopped. A run that a usage limit refused ends with `exitReason: usage_limit`. `alignfirst dispatcher status` shows the last turn and the awaited retry or usage limit, and `alignfirst dispatcher send` starts the retry at once. An expired login, a refused launch, a turn that a signal stopped, or another failure before the first successful turn of the run ends the dispatcher at once.
