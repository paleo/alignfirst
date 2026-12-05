---
name: alreview
description: "Execute the AlignFirst review protocol."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires Node.js or Bun, and Git.
metadata:
  author: Paleo
  version: "5.0.0"
  cli-version: "0.23.1"
  repository: https://github.com/paleo/alignfirst
---

Follow the `review` protocol guide if it is already in context. Otherwise, run `bunx --bun alignfirst@0.23.1 guide review` and follow it; the output includes the ticket directory and work file rules. Do not use your own plan mode.

With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.
