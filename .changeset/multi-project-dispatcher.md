---
"alignfirst": minor
---

Breaking: in `alignfirst.json`, a `dispatcher` section replaces the `assistant` section, and its `specRequest` and `specReady` are required; `alignfirst assistant new --dispatcher` fails when the main worktree has none. A dispatcher now handles tickets of several projects from the repository where it starts, requests a spec before a ticket that needs one, and asks its questions on the ticket board. It takes an answer, a spec path or a review only from a decider: a person its instructions name, else one with write access to the tracker or the repository. A non-interactive assistant leaves its questions in its report.
