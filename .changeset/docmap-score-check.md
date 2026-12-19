---
"@alignfirst/docmap": minor
"alignfirst": minor
---

The docmap guide states what a document holds, its shape and how to edit it. `docmap --report` scores each document, and `docmap --check --base <ref>` fails when a document above the score threshold or above 30,000 characters got worse than at the merge base. `--threshold <n>`, or `docmap.scoreThreshold` in `alignfirst.json`, sets the threshold (default: 20). The frontmatter key `skip_size_check: true` exempts a document from the size checks. `docmap --check` now also fails on a dead Markdown link: fix the links it reports, or pass `--skip-link-check` in a CI that runs it. Earlier versions ignore that flag with a warning. To improve an existing documentation, rank its documents with `docmap --report`, then follow `alignfirst setup guide docmap-rewrite-docs`.
