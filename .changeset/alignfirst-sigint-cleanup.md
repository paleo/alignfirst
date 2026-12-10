---
"alignfirst": patch
---

Ctrl+C on `alignfirst code` now lets the coding agent stop its background jobs before it exits. A second Ctrl+C force-quits; a repeated `SIGTERM` or `SIGHUP` is ignored.
