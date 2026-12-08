---
"alignfirst": patch
---

Fixed a race in which two `alignfirst sync` runs taking over the lock of a dead process could both hold it.
