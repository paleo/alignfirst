---
"alignfirst": patch
---

Fixed the `alignfirst sync` lock: two runs taking over the lock of a dead process could both hold it, and a run killed while creating the lock left it busy.
