---
"alignfirst": minor
---

Breaking: removed the `signature` setting of the `dispatcher` section in `alignfirst.json`. A configuration that still holds it is rejected: delete the property. The new `dispatcher.ownAccount` tells whose account the dispatcher acts from: by default, it is a guest that ends its comments with `— Dispatcher`. Added `tracker.statuses.spec`, the status of a ticket before its implementation, and `tracker.assignees`, which names who gets a ticket moved to a status. A dispatcher now asks each question in a thread, resumes an assistant once every open question has an answer, marks a settled question with a reaction and resolves its thread, and never moves a ticket back. Every assistant adds 👀 to a comment that it will act on, and moves its ticket from Spec to In progress once the implementation is decided. `alignfirst assistant guide dispatcher` no longer prints the playbook, which `alignfirst assistant guide playbook` prints.
