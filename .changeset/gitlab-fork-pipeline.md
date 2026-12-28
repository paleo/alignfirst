---
"alignfirst": patch
---

Fixed `alignfirst watch add gitlab mr` on a merge request whose pipeline runs in a fork. When the account may not read the jobs of the fork, the `checks` events count the pipeline as one check.
