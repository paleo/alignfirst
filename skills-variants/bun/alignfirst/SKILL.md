---
name: alignfirst
description: "Collaborative problem-solving protocols. Read when the user names AlignFirst or a protocol alias: alspec, alplan, AAD, alcatchup, alcatchupaad, alcatchupspec, almerge, alreview, or aldescription."
license: CC0 1.0
compatibility: Requires Node.js or Bun. The merge and review protocols also require Git.
metadata:
  author: Paleo
  version: "5.0.0"
  cli-version: "0.23.1"
  repository: https://github.com/paleo/alignfirst
---

Follow the requested protocol if its guide is already in context. Otherwise, run `bunx --bun alignfirst@0.23.1 guide <protocol>` and follow it. Each named guide includes the ticket directory and work file rules; add `--protocol-only` when they are already in context.

Protocol aliases: `alspec` → `spec`, `alplan` → `plan`, `al` or `AAD` → `aad`, `almerge` → `merge`, `alreview` → `review`, `aldescription` → `description`. The `alcatchup` alias runs `bunx --bun alignfirst@0.23.1 ticket --catchup` and then follows the user's instructions; `alcatchupaad` and `alcatchupspec` run it before the `aad` or `spec` protocol.

When no protocol is specified, run `bunx --bun alignfirst@0.23.1 guide` to choose one. For workflow explanations, run `bunx --bun alignfirst@0.23.1 guide overview`.

To install, configure or upgrade AlignFirst tooling in a project, run `bunx --bun alignfirst@0.23.1 setup` and follow it.

With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.
