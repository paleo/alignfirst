---
"alignfirst": minor
---

Breaking: replace `alignfirst install --with-skills`, now removed, with `alignfirst install --with-command-skills`. The command skills are one set of ten: the nine protocol skills and `alassistant`. The `aldispatcher` skill is gone, and the next update of the skills removes it: use `alignfirst dispatcher run`. `alignfirst doctor` now reports a missing `alassistant` beside the other command skills, accepts `alassistant` installed alone, and compares the version of each skill with the one that the release ships. `skills update` and `install` no longer ask for more skills when `alassistant` is installed alone.
