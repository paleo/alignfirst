---
"alignfirst": minor
---

Breaking: the new `dispatcher.review` section of `alignfirst.json` replaced the `autoMerge` and `orangeFlags` settings. A configuration that still holds one is rejected: delete the property. `review.when` tells which finished PR/MRs need a review: `"always"`, the default, or the list of the review criteria. The built-in criteria no longer apply: a project lists its own. `review.approvals` gives the number of approvals that a review takes. A dispatcher now merges a PR/MR in review once it is approved: a team that merges by itself says so in `dispatcher.instructions`. When the platform only queues or schedules a merge, as a merge queue does, the dispatcher now waits for it in review before it removes the workspace and closes the ticket.
