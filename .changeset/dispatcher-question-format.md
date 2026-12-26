---
"alignfirst": patch
---

Changed how a dispatcher writes its own questions. Each comment that waits for a decider's answer, a failure included, is a block `❓ D1 - {title}: … ➡️ {the recommendation}`, as the assistants write theirs. The blocks are numbered within the ticket that holds them, and written in the language of the ticket.
