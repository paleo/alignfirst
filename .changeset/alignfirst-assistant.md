---
"alignfirst": minor
---

Added the AlignFirst Assistant, formerly the `aligndev` CLI: the commands `assistant guide`, `assistant context` (formerly `assistant-instructions`), `code` and `project`, configured in `~/.alignfirst/settings.json`, and the `alassistant` skill. The session directories become `_sessions`, the registry keys `assistant` and `items._sessions`, and the harness variable `ALIGNFIRST_ASSISTANT_HARNESS`; the former names keep working until version 1, and `alignfirst setup guide upgrade` replaces them. Pinning is supported from this version, without a pre-merge `aligndev` or `alignfirst` beside it.
