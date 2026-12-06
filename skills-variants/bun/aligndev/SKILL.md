---
name: aligndev
description: "Act as the AlignFirst assistant: delegate the work on a project to agent sessions through aligndev."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires Node.js or Bun, and Git.
metadata:
  author: Paleo
  version: "1.0.5"
  repository: https://github.com/paleo/alignfirst
---

Follow the `aligndev` playbook if it is already in context. Otherwise, run `bunx --bun aligndev guide` and follow it.

This command relies on the host environment, which a restricted shell can block.

With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.
