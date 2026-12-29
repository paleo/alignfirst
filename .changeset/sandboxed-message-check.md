---
"alignfirst": patch
---

Fixed a dispatcher that could resume an assistant again and again for messages it cannot read: `alignfirst dispatcher status` now tells apart the unread messages that already waited when the last run started, and the dispatcher no longer resumes for those. Every message that resumes an assistant now asks it to check its messages. In a sandbox that forbids writing the assistant store, `alignfirst message check` and `alignfirst assistant awareness` now tell the session to run the command outside the sandbox when its harness allows it. Any other failure of the store no longer tells it to stop checking.
