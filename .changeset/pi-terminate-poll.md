---
"@alignfirst/pi-subagent": patch
"@alignfirst/pi-background": patch
---

Cleanup returns as soon as every owned process has exited, instead of waiting out the five-second grace when a descendant outlives the leader.
