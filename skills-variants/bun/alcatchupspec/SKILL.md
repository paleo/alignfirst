---
name: alcatchupspec
description: "Load the current AlignFirst task history, then execute the specification protocol."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires Node.js or Bun.
metadata:
  author: Paleo
  version: "5.0.0"
  cli-version: "0.23.1"
  repository: https://github.com/paleo/alignfirst
---

Run `bunx --bun alignfirst@0.23.1 ticket <ticket-id> --catchup` to load the ticket history. If the ticket ID is unknown, run `bunx --bun alignfirst@0.23.1 ticket --catchup` instead; the CLI deduces it from the branch. When it cannot, ask the user.

Then follow the `spec` protocol guide if it is already in context. Otherwise, run `bunx --bun alignfirst@0.23.1 guide spec` and follow it; the output includes the ticket directory and work file rules. Do not use your own plan mode.

With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.
