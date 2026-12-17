---
"alignfirst": minor
---

Breaking: in `alignfirst.json`, a `dispatcher` section replaces the `assistant` section. Its `specRequest` and `specReady` are required, and its `maxParallelAssistants` replaces `maxParallelTickets`, without a default: no limit applies unless you set one. `alignfirst assistant new --dispatcher` fails when the main worktree has no such section. A dispatcher now handles tickets of several projects from the repository where it starts, requests a spec before a ticket that needs one, and asks its questions on the ticket board. It takes an answer, a spec path or a review only from a decider: a person its instructions name, else one with write access to the tracker or the repository. With `autoMerge` disabled, it still merges a PR/MR that you ask it to merge. A non-interactive assistant leaves its questions in its report.
