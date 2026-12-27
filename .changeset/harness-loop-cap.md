---
"@alignfirst/pi-jobs": patch
---

Simplified the harness loop: it always pauses once its wake turns are used, and its actions no longer carry `last` and `capped`. The subagent runner is unchanged.
