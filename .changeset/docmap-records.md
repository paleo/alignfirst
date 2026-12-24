---
"@alignfirst/docmap": minor
"alignfirst": minor
---

Documents under a record directory, `decisions` or `reports` by default, no longer get a score: `docmap --report` lists them as records, and `docmap --check --base <ref>` skips them. The other errors of `--check` still apply to them. `--record-dir <dir>`, repeatable, replaces the default directories, and so does `docmap.recordDirs` in `alignfirst.json` under `alignfirst docmap`.
