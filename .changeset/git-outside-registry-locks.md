---
"alignfirst": patch
"@alignfirst/workspace": patch
"@alignfirst/service-openclaw-plugin": patch
---

Fixed `companion register`, `companion unregister` and `workspace setup`, which ran Git while holding a registry lock.
