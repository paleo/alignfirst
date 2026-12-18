---
"@alignfirst/workspace": patch
---

`workspace remove` of the current worktree now prints `Now run: cd '<main worktree>'`, as its guide states. This hint and the one printed when the shell cannot start now quote the path for the shell, so a path with an apostrophe works.
