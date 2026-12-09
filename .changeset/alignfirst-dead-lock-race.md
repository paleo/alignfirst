---
"alignfirst": patch
---

Fixed the `alignfirst sync` lock: two runs taking over the lock of a dead process could both hold it, and a run killed while creating the lock left it busy. A run of version 0.26 or older on the same work files can still take the lock from a newer run that has just taken it over.
