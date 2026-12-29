---
"alignfirst": minor
---

Added the variable `ALIGNFIRST_HOME`: an absolute path that replaces `~/.alignfirst` for the settings, the global assistant instructions, the assistant store, the watches, the state of the dispatchers and the companions. The sessions that the CLI launches receive it. The installed releases stay in `~/.alignfirst/install`, shared by every AlignFirst home. `alignfirst doctor` and `alignfirst dispatcher status` print the directory in use.
