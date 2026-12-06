---
"alignfirst": patch
"@alignfirst/workspace": patch
"aligndev": patch
---

A project-local workspace runtime is now ignored through a single `.data` rule. `setup init` writes it, the `setup` report checks it, and the `upgrade-data-dir` topic replaces `.local-wt` with it. The kernel still owns only `.data/logs/` and `.data/workspace-registry/`.
