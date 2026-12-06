---
"alignfirst": patch
"@alignfirst/workspace": patch
"aligndev": patch
---

A project-local workspace runtime is now ignored through a single `.data` rule. `setup init` writes it, the `setup` report checks it, and the `upgrade-data-dir` topic replaces `.local-wt` with it. A project set up with `alignfirst@0.24.0` replaces its `.data/logs/` and `.data/workspace-registry` rules with `.data`.

`setup init` and the `setup` report count a `.plans`, `.data` or `.local` rule only when it also matches a symlink. A trailing-slash rule such as `.data/` does not count, so `setup init` adds a bare `.plans` or `.data` rule beside it. The report labels read `.data ignored` and `.local ignored`. The kernel still accepts `.data/`, and owns only `.data/logs/` and `.data/workspace-registry/`.
