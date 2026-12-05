---
name: aldescription
description: "Execute the AlignFirst description protocol."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires Node.js or Bun.
metadata:
  author: Paleo
  version: "5.0.0"
  cli-version: "0.23.1"
  repository: https://github.com/paleo/alignfirst
---

Follow the `description` protocol guide if it is already in context. Otherwise, run `npx -y alignfirst@0.23.1 guide description` and follow it; the output includes the ticket directory and work file rules. Do not use your own plan mode.

With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.
