---
"alignfirst": patch
"@alignfirst/workspace": patch
"aligndev": patch
---

A project-local workspace runtime is now ignored through a single `.data` rule, which `setup init` writes and the `upgrade-data-dir` topic puts in place of `.local-wt`. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`. `setup init` and the `setup` report count only ignore rules without a trailing slash, such as `.plans` or `.data`.
