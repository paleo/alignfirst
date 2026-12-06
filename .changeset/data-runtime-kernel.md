---
"@alignfirst/workspace": minor
---

Moved the workspace runtime directory to `.data`: in a checkout, the kernel owns only `.data/logs` and `.data/workspace-registry`, and the rest of `.data` belongs to the project. A clone that still holds `.local-wt/workspace-registry` stays on `.local-wt` until its manual upgrade.
