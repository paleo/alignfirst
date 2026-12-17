---
"alignfirst": minor
---

Breaking: in `alignfirst.json`, a `dispatcher` section replaces the `assistant` section, and its `specGate` is required; `alignfirst assistant new --dispatcher` fails without it. A dispatcher now handles tickets of several projects from the repository where it starts, requests a spec before a ticket that needs one, and asks its questions on the ticket board.
