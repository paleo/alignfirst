---
"alignfirst": minor
---

Breaking: removed the `dispatcher.signature` setting of `alignfirst.json`. A configuration that still holds it is rejected: delete the property. A dispatcher now ends its comments with `— Dispatcher`, unless the new `dispatcher.ownAccount` tells that its account is its own. Added `tracker.statuses.spec`, where a ticket waits until its implementation is decided, and `tracker.assignees`, which names who gets a ticket moved to a status. A dispatcher now asks each question in a thread, resumes an assistant once every question has its answer, and resolves the thread of a settled question. Every assistant adds 👀 to a comment that it will act on. `alignfirst assistant guide dispatcher` no longer prints the playbook, which `alignfirst assistant guide playbook` prints.
