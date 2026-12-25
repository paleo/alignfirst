# @alignfirst/docmap

A lightweight documentation system for AI agents and humans. Keep project docs in a `docs/` folder with YAML frontmatter, browse and read them from the terminal.

See the [product page](https://alignfirst.paroi.tech/docmap) for a demonstration.

The CLI lists, reads, validates and scores docs, and ships its own authoring guide: run `docmap --guide` to learn what a document holds, and the conventions for naming and organizing documents.

_Inspired by the [OpenClaw](https://github.com/openclaw/openclaw/) docs system, which uses [Mintlify](https://www.mintlify.com/). This project doesn't depend on Mintlify._

## Installation

In your `AGENTS.md` or `CLAUDE.md` file:

```md
## Docmap - Seek Documentation

At the start of the session, before any investigation or code exploration, run `npx -y alignfirst docmap`. Then read the documentation relevant to the task.
```

### CLI runtimes

Use Node.js 22.11 or later with `npx -y @alignfirst/docmap`, or Bun with `bunx @alignfirst/docmap` (`bun x` is equivalent). Bun 1.4.4 is the tested baseline; compatibility with every older release is not promised. Published bins retain Node shebangs, so ordinary `bunx @alignfirst/docmap` runs Node when it is installed and Bun when Node is absent; `--bun` selects Bun explicitly.

Direct `bun <installed-entry.mjs>` and transparent project scripts launched with `bun --bun run <script>` preserve Bun in suggested commands. npm scripts retain their `--` argument separator. An explicit runner wins over project lockfiles; a lockfile alone never implies a docmap script. Embedded `alignfirst docmap` follows its enclosing AlignFirst invocation.

### Bootstrapping a docs/ directory (optional)

To bootstrap a `docs/` directory, wire docmap into a project, and migrate existing docs or skills, let an agent drive the setup. Ask your agent:

```md
Run `npx -y alignfirst setup guide docmap`. What are my options for bootstrapping a `docs/` directory in this project?
```

## How It Works

1. Uses a `docs/` directory at your project root.
2. All files and directories are preferably named in **kebab-case**.
3. Lists most of the readable text files.
4. `.md` files can start with YAML frontmatter. Add it when it adds value:

```markdown
---
summary: A short description of what this document covers.
read_when:
  - first situation when this document is useful
  - second situation
---

# Your Title Here

...
```

| Field | Required | Description |
| --- | --- | --- |
| `title` | No | Display name shown in listings. Falls back to the first `# heading` in the document body when absent. |
| `summary` | No | Short description. Omit if the title is self-explanatory. |
| `read_when` | No | When to consult this document. Omit if the scope is obvious. |

## CLI

Run the CLI from the project directory that contains your `docs/` directory.

```bash
# Short help, then the listing (lists recursively when the doc set is small)
docmap

# Full help
docmap --help

# Authoring guide (content rules and conventions)
docmap --guide

# List one or more subdirectories
docmap dir-a
docmap dir-a dir-b

# List everything recursively
docmap --recursive

# Read one or more documents (frontmatter stripped)
docmap docs/dir-a/doc-1.md
docmap docs/dir-a/doc-1.md docs/dir-b/doc-2.md

# Mix directories and files in one call
docmap dir-a docs/dir-b/doc-2.md

# Search documents (any term matches; best matches first)
docmap --search "api endpoint"

# Validate all files (names, frontmatter, links)
docmap --check

# Validate without the links, for a CI that must pass before its dead links are fixed
docmap --check --skip-link-check

# Also fail when a document got worse than at the merge base with a ref
docmap --check --base origin/main

# Score the documents; with paths, list every penalty of each
docmap --report
docmap --report docs/dir-a/doc-1.md

# Set the score threshold of --report and --check --base (default: 20)
docmap --report --threshold 30

# Name a directory of records, which have no score; repeatable (default: decisions, reports)
docmap --report --record-dir adr

# Use a custom docs root instead of docs/
docmap --root path/to/docs
```

### 20-document threshold

A bare invocation lists recursively when the tree holds fewer than 20 documents, and switchs to a top-level listing above that threshold. An explicit `--recursive` always walks the whole tree.

### Classification

Each positional path is resolved against the docs root:

- **Existing directory** → listed (honoring `--recursive`).
- **Existing file** → read (Markdown files have their frontmatter stripped; other files are served verbatim).
- **Neither** → a fuzzy basename search over listable files (so `database.md` resolves from anywhere in the tree). No match → a single `⚠ Not found: <path>` line.

Listings display each path prefixed with the docs root **relative to your working directory**: `docs/…` by default, or whatever `--root` points to (e.g. `--root config/docs` shows `config/docs/…`). That prefix is optional on input and trailing slashes are tolerated: `docs/dir-a/`, `docs/dir-a`, and `dir-a` resolve identically
