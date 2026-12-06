---
"alignfirst": patch
"@alignfirst/workspace": patch
"aligndev": patch
---

A project-local workspace runtime is now ignored through a single `.data` rule. `setup init` writes it, the `setup` report checks it, and the `upgrade-data-dir` topic replaces `.local-wt` with it. The kernel still owns only `.data/logs/` and `.data/workspace-registry/`. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`.
