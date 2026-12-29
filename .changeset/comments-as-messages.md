---
"alignfirst": minor
---

A dispatcher now follows the comments of a ticket from its claim: it adds the 👀 and sends a comment posted during a run to the running assistant as a message. `alignfirst dispatcher status` shows the messages that an assistant left unread, and the dispatcher resumes it to read them. `alignfirst message send --ticket`, from a dispatcher, reaches only an assistant that this dispatcher started. The assistant store has a new format, which an earlier release on the same machine cannot use: after the update, a background one included, restart the running dispatchers, which otherwise fail at their next turn. In a project that pins an earlier release, and after a return to one, the commands that use the store fail, `dispatcher` and `feedback` among them.
