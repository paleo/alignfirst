---
"@alignfirst/docmap": minor
"alignfirst": minor
"aligndev": minor
---

Added a check of the CLI version against the version pinned by the installed skills: depending on `versionMismatch` in `~/.alignfirst/settings.json`, the CLI updates the skills in the background, stops, or ignores the difference. `alignfirst doctor` shows the pins.
