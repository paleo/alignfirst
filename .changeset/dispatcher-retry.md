---
"alignfirst": minor
---

`alignfirst dispatcher run` retries a failed turn up to three times, after 1, 5 and 15 minutes, while its assistants keep running, and prints the reason of each failure. `alignfirst dispatcher send` starts a waiting retry at once. An expired login, a refused launch, a turn stopped from outside, or a failure before the first successful turn of the run ends the dispatcher at once.
