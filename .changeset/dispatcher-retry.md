---
"alignfirst": minor
---

`alignfirst dispatcher run` now retries a failed turn up to three times, after 1, 5 and 15 minutes, while its assistants keep running. `alignfirst dispatcher send` starts the retry at once. An expired login, a refused launch, or a failure before any turn has succeeded still ends the dispatcher at once.
