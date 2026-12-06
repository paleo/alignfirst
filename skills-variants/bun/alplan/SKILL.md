---
name: alplan
description: "Execute the AlignFirst planning protocol."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires Node.js or Bun.
metadata:
  author: Paleo
  version: "4.0.2"
  repository: https://github.com/paleo/alignfirst
---

Follow the `plan` protocol guide if it is already in context. Otherwise, run `bunx --bun alignfirst guide plan` and follow it; the output includes the ticket directory and work file rules. Do not use your own plan mode.

With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.
