---
name: aldispatcher
description: "Act as an AlignFirst dispatcher: hand tickets to AlignFirst Assistants, each on a ticket of its own, and track them."
disable-model-invocation: true
license: CC0 1.0
compatibility: Requires the AlignFirst CLI, and Git.
metadata:
  author: Paleo
  version: "1.0.0"
  repository: https://github.com/paleo/alignfirst
---

The user asks you to dispatch tickets. If the AlignFirst Assistant playbook is already in context, take this as their request. Otherwise, run `alignfirst assistant guide` and follow it.

This command relies on the host environment, which a restricted shell can block.
