---
title: Docmap Architecture
summary: How docmap works internally — source structure, CLI flow, frontmatter parsing, and output formatting.
read_when:
  - onboarding to the docmap codebase
  - understanding how the CLI processes docs
  - adding a new CLI option or changing output format
  - debugging frontmatter parsing, the check or a score
---

# Architecture

Docmap is a CLI tool that turns a `docs/` directory of YAML-frontmatted Markdown files into a browsable documentation system. Inspired by [OpenClaw](https://github.com/openclaw/openclaw/)'s `scripts/docs-list.js` — specifically its hand-rolled frontmatter parser and the `read_when`/`summary`/`title` pattern — with no external runtime dependencies.

## Source Structure

The TypeScript modules in `packages/docmap/src/`, compiled to `packages/docmap/dist/` via `tsc`:

| Module | Responsibility |
| --- | --- |
| `src/parser.ts` | YAML frontmatter extraction (`extractMetadata`) and stripping (`stripFrontmatter`). |
| `src/formatter.ts` | Directory reading, listing and formatting, name validation, file resolution (`readDocFile`). |
| `src/check.ts` | `--check` and `--report`: the walk, the errors, the ratchet. |
| `src/document.ts` | A document as blocks, words, links and anchors. |
| `src/score.ts` | The penalties of a document, and their weights. |
| `src/tree.ts` | The reference root, and the two trees a score reads: the disk and a commit. |
| `src/report.ts` | The output of `--report` and of the ratchet. |
| `src/search.ts` | Ranked `--search`: text folding, tiered scoring, ordering, result cap. |
| `src/locales/` | Per-language stopwords, prefix-stem rules, and irregular-plural pairs behind the `SearchLocale` contract (`en`, `fr`); an ordered registry in `index.ts`. |
| `src/cli.ts` | Argument parsing, flow orchestration, invocation adaptation, and help/guide rendering (the `--guide` body is read from `templates/guide.md`). |
| `src/invocation.ts` | Dependency-free `@alignfirst/docmap/invocation` export: launcher/runtime evidence, verified scripts and structured command rendering for first-party CLIs. |
| `src/node-version.ts` | Dependency-free `@alignfirst/docmap/node-version` export for the first-party CLIs: `unsupportedNodeHint()` and `runCli()`. See [Unsupported Node.js Hint](#unsupported-nodejs-hint). |

Entry point: `packages/docmap/bin/docmap.mjs` → `runCli()` imports `packages/docmap/dist/cli.js` → calls `main()` → returns an exit code.

### Unsupported Node.js Hint

The `alignfirst` and `docmap` bins guide a user on a Node.js below the package's `engines` minimum, only when something fails. `unsupportedNodeHint(packageJson)` returns one line naming the running version, the minimum and the `bunx --bun` alternative. It returns `undefined` under Bun, on a supported Node.js, or when `engines.node` is not a plain `>=x.y.z`.

Each bin passes its CLI to `runCli()` through a dynamic import, so a CLI that fails to load still gets the hint. `runCli()` writes the hint to stderr after a nonzero exit code or a crash. On a supported Node.js, a crash propagates unchanged. The module must run on Node.js 18: it uses no newer API.

## Listable Files

Listings, `--recursive`, `--search`, `--check`, `--report`, and the bare-invocation threshold all walk the tree through one gate: `isListable(name)` in `src/formatter.ts`. It matches the file's lowercased extension against `LISTABLE_EXTENSIONS` — a curated allowlist of readable text formats (Markdown and prose, diagrams-as-text, markup, data/config, schemas/IDLs) grouped by comment blocks in the source. `CHANGELOG*` files are excluded regardless of extension. Binary or hard-to-read formats (PDF, images, office documents) are simply absent from the set, so the choice is a cheap, predictable name check with no byte-sniffing.

Two name rules layer on top of the extension match, both keyed on the file's basename:

- **Secret env files are denied** — a bare `.env`, `.env.local`, or `.env.<stage>.local` (`isSecretEnvFile`). This denial wins over every allow rule and is also enforced in `readDocFile`, so an explicit `docmap .env` refuses rather than dumping secrets into an agent's context.
- **Env templates and template suffixes are allowed** — `.env.example` and its `.sample`/`.template`/`.dist` variants (`isEnvTemplate`), and more generally any file whose name ends in a `TEMPLATE_SUFFIXES` entry. `extensionOf` strips that trailing suffix before the allowlist lookup, so `config.yaml.example` lists on `.yaml`.

A narrower predicate, `isMarkdown(name)`, selects the Markdown files. They alone get the frontmatter parsing, the fallback `# heading` title, the frontmatter and title checks, and the frontmatter stripping on read. Any other listable file lists as a bare path and is served verbatim; only its name is checked.

Positional classification (step 5 below) is independent of this allowlist: an explicit path is `statSync`-tested, and any existing file is read regardless of extension — except a secret env file, which `readDocFile` refuses. The allowlist governs what a walk **discovers**, not what an explicit read **accepts**; only the secret-env denial constrains explicit reads.

The `--guide` text lives as Markdown in `packages/docmap/templates/guide.md` with three placeholders: `{{PM}}` for a bare invocation, `{{PM_ARGS}}` for one that forwards arguments, and `{{COMMANDS}}` for the rendered "Browsing with the CLI" command block. `{{PM}}` and `{{PM_ARGS}}` differ only for npm, whose `run` script needs a `--` separator before args (`npm run docmap` vs `npm run docmap --`); every other manager forwards args verbatim, so both resolve to the same command. `renderGuide()` reads the file via `new URL("../templates/guide.md", import.meta.url)` — the path resolves from both `src/cli.ts` (dev/test) and `dist/cli.js` (published), each one level under the package root — and substitutes all three tokens. `templates/` is listed in `package.json` `files` so it ships with the package.

Help and guide command lists are built from shared `CommandRow[]` builders (`browseCommands`, `moreCommands`, `guideCommands`) and rendered through one `renderCommands()` helper that pads each command to the group's longest, so the `#` comments stay vertically aligned for any package-manager prefix. Short help, full help (`Commands:` + `More:`), and the guide's `{{COMMANDS}}` block all flow through it; each group aligns independently. Command blocks use `bash` fences. Search examples share the comment `search documents (prefer browsing the documentation map)`.

`MainOptions.showRootCommandInShortHelp` defaults to `true`. AlignFirst sets it to `false` for `context` to omit the bare root-command example. Listings, full help and the authoring guide are unaffected. When selected docs exist, context adds “Before working on a task, read the documents relevant to it.” above the embedded help.

An explicit `--root <value>` is threaded through **every** suggested command, not documented as a standalone row: `commandsWithRoot()` folds `--root <value>` into the `PackageManagerCommands` prefix once, so short help, full help, the guide's `{{COMMANDS}}`, and the `{{PM_ARGS}}` substitutions in the guide body all render commands that target the same custom root (`docmap --root config/docs --recursive`, `npm run docmap -- --root config/docs …`). Because the fold adds an argument, both `base` and `withArgs` derive from `withArgs` — the form that carries npm's `--` separator. The `--root <path>` documentation row lives in `moreCommands` (full help only) and is shown **only when no root is active** (`showRootOption = root === undefined`); once a real root is folded in, every command already demonstrates it, so the generic row is dropped to avoid a doubled `--root`. A bare invocation still prints short help when `--root` is passed, since `--root` is a flag, not a positional.

`detectPackageManager()` adapts the shared invocation helper to docmap's command prefixes. The helper separates launcher identity from actual runtime, which comes from `process.versions.bun`, not a user agent's advertised Node version. Explicit npm/npx, Bun, pnpm or yarn runner evidence takes precedence over project files. npm runner suggestions normalize to noninteractive `npx -y @alignfirst/docmap`; Bun-runtime suggestions use `bunx --bun @alignfirst/docmap`. A direct launch suggests the bare `docmap` under Node.js and under Bun; only a version override forces a package runner from it.

A project script is retained only when lifecycle metadata, its manifest entry, the actual CLI entry point and immediate-parent launch evidence agree. Custom names and npm's argument separator are preserved. Shell programs, stale ancestor metadata and fixed-subcommand scripts fall back safely. Lockfiles neither select the standalone runner nor fabricate a script. Bun-owned scripts running under Bun use `bun --bun run <script>`; ordinary `bun run` can still honor a Node shebang.

`InvocationCommand` carries executable and argv separately from rendered `base`/`withArgs`. Counterpart package commands never reuse a self script. Yarn 2+ uses `yarn dlx`; Yarn Classic and unknown Yarn versions fall back to `npx -y`. The detected Yarn major is retained separately from verified script ownership, so Classic self scripts remain usable. Template substitutions use callbacks to preserve literal dollar sequences in command text. The public subpath loads independently of CLI startup and must be built before its consumers. AlignFirst injects its enclosing command for embedded docmap, including companion roots; that override wins over standalone detection.

## CLI Flow

`main()` in `src/cli.ts` drives everything:

1. **Parse args** — `parseArgs()` collects the flags, the positional **paths** and the unknown flags. A flag with a value, such as `--search`, consumes the next token; without one, it is unknown. A token that starts with `--` is never a path. An unknown flag gets a warning on stderr and is skipped.
2. **Resolve base directory** — `--root` or default `docs/` relative to `cwd`. The **display prefix** is `relative(cwd, baseDir)` — `docs` by default, or the root's path for a custom `--root` (e.g. `config/docs`, or `../shared` outside cwd). All displayed paths carry this prefix, so they stay real and openable; the empty prefix (root === cwd) yields bare paths.
3. **Mode dispatch** — modes are tried in precedence, and each prints only its own output: `--help` → `--guide` → `--search` → `--report` → `--check` → listing/read. Only `--check` returns `1`, on a failure. `--check` and `--report` return `2` on a usage error. Help and guide text is rendered from the auto-detected package manager, so every shown command is copy-pasteable.
4. **`--search`** → `searchDocs()` in `src/search.ts` walks the tree (`collectAllFiles`), reads each file once, and scores it against the query. Query terms are tokenized (split on non-alphanumeric characters), accent-folded (lowercase, NFD combining marks stripped, `œ`/`æ` expanded), and dropped when any locale flags them as stopwords (an all-stopwords query keeps its terms). Each kept term then becomes a **variant set**: the word plus, when a locale's irregular-pair table has it (index/indices, œil/yeux), its other number — each prefix-stemmed by the first `src/locales/` entry whose rule changes it (`dependency` and `dependencies` → `dependenc`, `chevaux` → `cheva`). Document tokens are only accent-folded, never stemmed: every stem is a prefix of the query word, so a document containing the exact query form always matches, and cross-form matching comes from the shared prefix. Matching is OR: a file matches when any term occurs. Each file exposes three folded haystack tiers — relative path + title (weight 3), summary + read_when (weight 2), body (weight 1) — and a term scores `weight × occurrences` per tier (occurrences = tokens containing any variant, capped at 3), plus 1 when some token equals a variant exactly. Results order by distinct terms matched, then total score, then path. The top 20 render as file bullets, followed by `… and N more matches` when truncated, or a single `No documents match: <terms>` line when nothing matches. A result whose body matched also carries a grep-style snippet sub-line — `> <line>: <text>`, the body line with the most distinct query terms (earliest on tie), clipped to a 150-character window around the first matched term. Line numbers count raw file lines (frontmatter included), so they are correct when opening the file; metadata-only matches get no snippet, since the bullet already shows the matching fields. Snippets are computed only for the 20 displayed results.
5. **Classify positionals** — each path is normalized (trailing slashes stripped, leading display prefix removed; the bare prefix → root), resolved under the base dir, then `statSync`-tested. Existing directory → listing bucket; everything else (existing file, or missing) → read bucket. `statSync` throwing on a missing path is caught and treated as "not a directory". The filesystem is the source of truth — no extension heuristic here; an explicit file path is read whatever its extension (the listable-extension allowlist gates discovery walks, not explicit reads), the sole exception being a secret env file that `readDocFile` refuses.
6. **Listings** — `listDirectory()`/`formatDirectory()` or `formatRecursive()` list each directory-classified path. Without positionals, or with `--recursive` and no directory positional, the root is listed. Only files, without `--recursive`, give no listing. A **bare** invocation (no positional, no mode, no `--recursive`) starts with the short help. Below 20 listable files it lists recursively (`countFilesUpTo`); from 20, it keeps the top-level listing. `renderListingTarget()` never renders a bare title: a missing root gives a `No documentation folder at <root>/` line, and an empty target keeps its title with a `_No documents here._` note. Both keep exit code 0.
7. **Reads** — each read-bucket path goes through `readDocFile()` (direct path, then fuzzy basename search). A resolved result is wrapped in `<document_file>` tags; an unresolved one becomes a single generic `⚠ Not found: <path>` line (same wording for a mistyped file or directory — classification can't read intent, and a not-found read keeps exit code 0). Reads follow listings, separated by a blank line.

## Frontmatter Contract

A YAML frontmatter block (`---` delimiters) is optional. The parser in `src/parser.ts` is hand-rolled (no YAML library):

- Finds the closing `\n---` after the opening `---`.
- Extracts `title` (string), `summary` (string), `read_when` (list of `- item` entries), `skip_size_check` (only `true`), and the file lines that the score needs.
- Strips surrounding quotes from values.
- Returns an `error` string for an unterminated frontmatter or an invalid `skip_size_check`. Missing frontmatter is not an error.

`title` is optional. When absent (no frontmatter, or frontmatter without `title`), `extractFallbackTitle` scans the document body for the first `# heading` (skipping fenced code blocks). `summary` and `read_when` are recommended but not enforced by `--check`.

## Formatting and Output

Listing output is Markdown:

- **Flat listing** (`formatDirectory`) — `# Title`, optional `## Sub-directories` tree, then file bullets.
- **Recursive listing** (`formatRecursive`) — Heading level increases with depth (`#`, `##`, `###`…).
- **File bullets** — ``- `docs/path/file.md` — Title`` with optional `**Summary:**` and `**Read when:**` lines below.

Warnings (⚠) appear inline for name issues or frontmatter errors.

## Checks and Scores

`--check` and `--report` share one walk of the docs tree or of the given paths (`src/check.ts`). It reads each document once.

An **error** is a defect with one fix: an unsafe name, a broken frontmatter, a missing title, a dead link. Any error fails `--check`. A given path also gets the name check of its directories. A **score** sums the penalties of a document against the guide (`src/score.ts`). Only the ratchet fails a document on its score.

`src/document.ts` reads Markdown with a hand-rolled scanner, to keep docmap free of dependencies. It covers inline links with a title or an angle-bracket destination, reference definitions, backslash escapes, and ATX and underlined headings. A link with a scheme or a leading `//` is external. Line endings are normalized to LF.

Two roots resolve the paths:

- The **docs root** holds the documents and gives their display paths.
- The **reference root** is the Git top level of the working directory, or the working directory outside a repository. A link that starts with `/` and a code-span path resolve from it.

The checks read a **tree** for what lies outside a document: its files, and the anchors of a linked document (`src/tree.ts`). The disk tree serves the errors and the current scores. The tree of the base commit serves the base scores: removing a file raises the score of the documents that name it. Both trees use the ignore rules of the working tree. A symlink of the base tree resolves to its target, as on the disk. A code-span path is checked when its first segment is a top-level directory of either tree.

`--check --base <ref>` adds the ratchet. It compares each document with the merge base of `<ref>` and `HEAD`. A document above the threshold fails when its score rose, and a document above the ceiling when it grew. A renamed document compares with its former path, and a document absent at the base counts as empty. The ratchet needs Git, and the docs root inside the reference root.

## Development

| Command | Purpose |
| --- | --- |
| `npm -w @alignfirst/docmap run build` | Compile TypeScript (`src/` → `dist/`) |
| `npm -w @alignfirst/docmap test` | Run tests with Vitest |
| `npm run lint` | Biome, markdownlint-cli2 and the docmap check of `docs/` (root) |

Tests live in `packages/docmap/test/`. The listing, read and search tests use the fixture trees of `packages/docmap/test/fixtures/`, each passed via `--root`. The check tests build their trees, and their Git repositories, in temporary directories.

## Authoring Guide and Setup

The authoring conventions (frontmatter contract, naming, workflow) ship with the CLI as `templates/guide.md`: `docmap --guide` prints that file, rendered with the project's package-manager prefix. Project setup — bootstrapping a `docs/` tree, wiring docmap into a repo, and migrating existing docs or skills — lives in the `docmap` topics of the AlignFirst setup guide: `alignfirst setup guide docmap`.
