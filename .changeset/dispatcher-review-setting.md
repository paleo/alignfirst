---
"alignfirst": minor
---

Breaking: the `dispatcher.review` section of `alignfirst.json` replaced the `autoMerge` and `orangeFlags` settings. A configuration that still holds one is rejected: delete the property. `review.when` tells which finished PR/MRs need a review: `"always"`, the default, or a list of criteria, which replaces the built-in ones. A dispatcher now merges a PR/MR in review once it is approved: `review.approvals` gives the number of approvals, and the rules of the platform without it. A team that merges by itself says so in `dispatcher.instructions`.
