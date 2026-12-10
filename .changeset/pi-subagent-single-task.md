---
"@alignfirst/pi-subagent": minor
---

Breaking: `subagent` runs one task per call; `tasks` and `chain` are removed, and parallel work uses several `subagent` calls in one message, at most four children at once. The result is one flat object, and child usage is recorded per model in the session's cost. Requires Pi 1.8.0 or later.
