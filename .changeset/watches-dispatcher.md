---
"alignfirst": minor
---

Added `alignfirst watch`, which waits for a change on an issue, an issue list, a PR/MR or the output of a command, optionally judged by a coding agent chosen through `--judge-profile` or the `watch.judge` setting; `alignfirst assistant new|resume|status|tree`, which start and follow non-interactive assistants; the dispatcher, an assistant that hands each ticket to an assistant of its own and tracks them, with its guide `alignfirst assistant guide dispatcher` and `assistant new --dispatcher`; and the `assistant` section of `alignfirst.json`, with the question channel and the dispatcher settings. Renamed the coordinating agent of the review protocol to the review lead.
