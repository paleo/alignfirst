---
"@alignfirst/workspace": minor
"alignfirst": minor
---

To keep sharing `.local` between worktrees, list it in `workspace.sharedDirs`. It then follows the rules of any shared directory: `workspace setup` creates it in the main worktree when it is missing, and refuses it when it is tracked. When it is not listed, setup still links an untracked `.local` of the main worktree, with a warning. This implicit share ends with AlignFirst 1.0.
