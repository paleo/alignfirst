---
"alignfirst": minor
---

Added the variable `ALIGNFIRST_HOME`: an absolute path that replaces `~/.alignfirst` for the settings, the global assistant instructions, the assistant store, the watches, the state of the dispatchers and the companions. The sessions that the CLI launches receive it. The installed releases stay in `~/.alignfirst/install`, whatever the variable. They and the skills are shared, so the `cliVersion` and the `manageSkills` of every directory count for `alignfirst update` and `alignfirst skills`. `alignfirst doctor` and `alignfirst dispatcher status` print the directory in use.
