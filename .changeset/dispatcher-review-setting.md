---
"alignfirst": minor
---

Breaking: the `dispatcher.review` section of `alignfirst.json` replaced the `autoMerge` and `orangeFlags` settings. A configuration that still holds one is rejected: delete the property. `review.when` tells which finished PR/MRs need a review: `"always"`, the default, or a list of review criteria. The built-in criteria are gone: a project lists its own. `review.approvals` gives the number of approvals that a PR/MR needs. A dispatcher now merges a PR/MR in review once it is approved. A team that merges by itself says so in `dispatcher.instructions`. Where the platform only queues or schedules a merge, as a merge queue does, the ticket now stays in review until the merge.
