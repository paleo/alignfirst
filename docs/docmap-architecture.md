---
title: Docmap Architecture
summary: The modules of docmap, its modes, the model of the check and the score, and the subpaths other packages import.
read_when:
  - onboarding to the docmap codebase
  - changing a docmap mode, the check or the score
  - changing how a CLI suggests its own commands
---

# Docmap Architecture

Docmap turns a `docs/` tree of Markdown files into documentation that a human or an agent browses from the terminal. The source is in `packages/docmap/src/`. Docmap has no runtime dependency: its frontmatter parser and its Markdown scanner are hand-rolled.

## Map

`packages/docmap/bin/docmap.mjs` runs `main()` of `src/cli.ts`, which returns the exit code.

| Module | Holds |
| --- | --- |
| `src/cli.ts` | The arguments, the modes, the help, and the rendering of `templates/guide.md` |
| `src/formatter.ts` | The walk of the tree, the listings and the reads |
| `src/parser.ts` | The frontmatter |
| `src/search.ts`, `src/locales/` | `--search`, and the language rules of its query words |
| `src/check.ts` | `--check` and `--report`: one walk, the errors, the ratchet |
| `src/document.ts` | A document as blocks, links and anchors |
| `src/score.ts` | The penalties and their weights |
| `src/tree.ts` | The reference root, and the trees of the disk and of a commit |
| `src/report.ts` | The output of `--report` and of the ratchet |
| `src/invocation.ts` | Public subpath: the commands a CLI suggests to its user |
| `src/node-version.ts` | Public subpath: the hint for an unsupported Node.js |

```mermaid
flowchart LR
  cli --> formatter & search & check
  formatter & search --> parser
  search --> locales
  check --> document & score & tree & report
  tree --> git[(Git)]
```

## Modes

One call runs one mode. The first flag in this order wins.

| Mode | Output | Exit code |
| --- | --- | --- |
| `--version`, `--help`, `--guide` | Text | 0 |
| `--search` | The ranked documents | 0 |
| `--report` | The errors and the scores | 0, or 2 on a usage error |
| `--check` | The errors, then the ratchet with `--base` | 1 on a failure, 2 on a usage error |
| Listing and read | The listings, then the documents | 0 |

An unknown flag gets a warning on stderr and is ignored.

The filesystem classifies a positional path. A directory under the docs root is listed. Anything else is read: the exact path first, then any file whose path ends with it. A missing document prints `⚠ Not found` and keeps the exit code 0.

A call without a path, a mode or `--recursive` prints the short help, then the listing of the root. Below 20 listable files, that listing is recursive.

Every displayed path starts with the display prefix: the docs root relative to the working directory. The path stays openable. On input, the prefix is optional.

Every command that docmap suggests runs as given: it carries the command prefix of the caller and the `--root` of the call.

## Files

A walk discovers the files that `isListable()` accepts: readable text formats by extension, without `CHANGELOG*`. A path given explicitly is read whatever its extension. A secret env file, such as `.env` or `.env.local`, is neither listed nor read, so that its secrets stay out of an agent's context.

Only Markdown files have a frontmatter, a fallback title from their first `# heading`, a title check and a score. Another listable file lists as a bare path, and is read verbatim. The fields of the frontmatter are in the authoring guide: `docmap --guide`.

## Search

`--search` scores every listable file in three tiers: the path and the title weigh 3, the `summary` and the `read_when` items 2, the body 1. A file matches when it holds any query word. The files that match the most distinct words come first.

Only the query words are folded to a stem, never the document. The rules of each language implement `SearchLocale` in `src/locales/`.

## Check and Score

`--check` and `--report` read each document once.

An **error** is a defect with one fix: an unsafe name, a broken frontmatter, a missing title, a link to a missing file or heading. Any error fails `--check`. A **score** adds the penalties of a document against the authoring guide. Only the ratchet fails a document on its score.

A **record** is a dated document that nobody rewrites, under a record directory of the docs root. The errors apply to it. It has no score, and the ratchet skips it.

Two roots resolve the paths:

- The **docs root** holds the documents, and gives their display paths.
- The **reference root** is the Git top level of the working directory, or the working directory outside a repository. A link that starts with `/` and a path in a code span resolve from it.

The checks read a **tree** for what lies outside a document: the files it names, and the anchors of a linked document. The disk tree serves the errors and the current scores. The tree of the base commit serves the base scores, so that removing a file raises the score of the documents that still name it. Both trees use the ignore rules of the working tree.

`--check --base <ref>` adds the **ratchet**. It compares each document with the merge base of `<ref>` and `HEAD`:

| Document | Fails when |
| --- | --- |
| Above the score threshold | Its score rose |
| Above 30,000 characters | It grew |

A renamed document compares with its former path. A document absent at the base counts as empty. The ratchet needs Git, and the docs root inside the reference root.

## Public Subpaths

Other packages of this repository import two subpaths of `@alignfirst/docmap`. Both load without the CLI. The root `build` script builds docmap first, since its consumers read its `dist/`.

`@alignfirst/docmap/invocation` gives a CLI the commands it suggests to its user:

- The **launcher** is direct, a package runner or a project script. It is resolved apart from the **runtime**, Node.js or Bun.
- A project script is kept only when its lifecycle variables, its manifest, the entry point and the parent process all agree. Otherwise, the command falls back to a package runner.
- A command for another package never reuses the script of the caller.

`@alignfirst/docmap/node-version` gives `runCli()`. The bins of AlignFirst and docmap run their CLI through it. When the CLI fails on a Node.js below the `engines` minimum of the package, it ends the output with a hint.

AlignFirst embeds docmap as `alignfirst docmap` (`packages/alignfirst/src/commands/docmap.ts`). It calls `main()` with its own command prefix, its docs root, and the score threshold, record directories and ticket pattern of `alignfirst.json`.

## Development

| Command | Purpose |
| --- | --- |
| `npm -w @alignfirst/docmap run build` | Compile `src/` to `dist/` |
| `npm -w @alignfirst/docmap test` | Run the tests |
| `npm run lint` | Biome, markdownlint and the docmap check of `docs/`, at the root |

The tests are in `packages/docmap/test/`. The listing, read and search tests run on the fixture trees of `test/fixtures/`. The check tests build their trees and Git repositories in temporary directories.

The setup of docmap in a project is in the AlignFirst setup guide: `alignfirst setup guide docmap`.
