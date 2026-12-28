---
"alignfirst": patch
---

Fixed `alignfirst watch add gitlab mr` on a merge request whose pipeline runs in a fork. The `checks` events count the pipeline as one check when the account may not read the jobs of the fork, or when the pipeline failed without any job, in a fork or not. A skipped or manual pipeline whose jobs are not readable counts no check.
