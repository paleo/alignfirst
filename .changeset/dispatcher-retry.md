---
"alignfirst": minor
---

`alignfirst dispatcher run` retries a failed turn up to three times, after 1, 5 and 15 minutes, while its assistants keep running. It waits out a usage limit for up to 35 days: it probes the account with a short prompt outside the session of the dispatcher, then resumes that session, and its dispatcher resumes the assistants that the limit stopped. The wait survives a restart of `dispatcher run`. A run that a usage limit refused ends with `exitReason: usage_limit`. `alignfirst dispatcher status` shows the last turn, and the wait with each of its attempts, and `alignfirst dispatcher send` starts the next attempt at once. An expired login, a refused launch, a turn that a signal stopped, or another failure before the first successful turn of the run ends the dispatcher at once. The assistant store has a new format: an earlier release on the same machine can no longer use it.
