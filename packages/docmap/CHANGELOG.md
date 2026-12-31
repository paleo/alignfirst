# @alignfirst/docmap

## 0.16.1

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.

## 0.16.0

### Minor Changes

- 3b463b9: Documents under a record directory, `decisions` or `reports` by default, no longer get a score: `docmap --report` lists them as records, and `docmap --check --base <ref>` skips them. The other errors of `--check` still apply to them. `--record-dir <dir>`, repeatable, replaces the default directories, and so does `docmap.recordDirs` in `alignfirst.json` under `alignfirst docmap`.

## 0.15.0

### Minor Changes

- e5d2a19: The docmap guide states what a document holds, its shape and how to edit it. `docmap --report` scores each document, and `docmap --check --base <ref>` fails when a document above the score threshold or above 30,000 characters got worse than at the merge base. `--threshold <n>`, or `docmap.scoreThreshold` in `alignfirst.json`, sets the threshold (default: 20). The frontmatter key `skip_size_check: true` exempts a document from the size checks. `docmap --check` now also fails on a dead Markdown link: fix the links it reports, or pass `--skip-link-check` in a CI that runs it. Earlier versions ignore that flag with a warning. To improve an existing documentation, rank its documents with `docmap --report`, then follow `alignfirst setup guide docmap-rewrite-docs`.

## 0.14.0

### Minor Changes

- f120ea7: Removed `ALIGNFIRST_NODE_HINT` and the `NODE_HINT_VARIABLE` export of `@alignfirst/docmap/node-version`: the unsupported Node.js hint can no longer be silenced.

### Patch Changes

- f120ea7: A direct launch under Bun now prints the bare command, as under Node.js.

## 0.13.1

### Patch Changes

- fc926fc: On a Node.js below the supported minimum, a failed command now ends with a hint: upgrade Node.js, or run the CLI with `bunx --bun`.

## 0.13.0

### Minor Changes

- d440e00: Added workspace guidance and configured development-server commands to context and assistant instructions. Improved Docmap help and added a programmatic option to omit the root example from short help.

## 0.12.0

### Minor Changes

- 8d9b706: Added Bun CLI execution with runtime-preserving follow-up commands. Use `bunx --bun` for published CLIs or `bun --bun run` for project scripts on Bun-only hosts.

## 0.11.2

### Patch Changes

- 9835d7e: Improved documentation about the agent snippet.

## 0.11.1

### Patch Changes

- 7af8fd1: Use the `npx` command by default.

## 0.11.0

### Minor Changes

- 30b9db6: Moved to the `@alignfirst` npm scope. `alignfirst` itself stays unscoped, and the previous names are deprecated and receive no further releases.
  
  Replace the `@paleo/` prefix in your dependencies, then in the two scaffolded files that hardcode the scope as a path: the `include` of `./node_modules/@alignfirst/openclaw-test/docker-compose.yml` in `docker-compose.yml`, and `plugins.load.paths` under `node_modules/@alignfirst/openclaw-{discord,slack}-mock` in `openclaw.json`. A bumped dependency alone leaves `openclaw-test env up` failing on a missing Compose include, with the mock channels unloaded.

### Patch Changes

- 30b9db6: Added the `homepage` field pointing to https://alignfirst.paroi.tech, and a link to the product page in the README of each presented product.

> Version 0.10.0 and every version below it was published as `@paleo/docmap`.

## 0.10.0

### Minor Changes

- 44e1f9e: The CLI can be embedded with an injected command prefix.

## 0.9.1

### Patch Changes

- 801309f: Published from CI with an npm provenance attestation, verifiable with `npm audit signatures`.

## 0.9.0

### Minor Changes

- 23c4353: Improved the search feature: any term matches (best matches first), accent- and plural-insensitive, body text included. Results matching in the body show the matching line with its line number.

## 0.8.2

### Patch Changes

- Document the 20-document listing threshold under its own README heading.

## 0.8.1

### Patch Changes

- Listing an empty docs folder now keeps the title and appends an explicit `No documents here.` note, and pointing docmap at a folder that does not exist reports it instead of printing an empty title. When you pass `--root <path>`, that flag is now folded into every command suggested in the short help and the authoring guide, so each one is copy-pasteable against your custom root.

## 0.8.0

### Minor Changes

- docmap now lists readable text files beyond Markdown — plain text, diagrams-as-text (`.dsl`, `.mermaid`, `.drawio`), markup (`.xml`, `.html`), data (`.json`, `.yaml`, `.csv`, `.toml`), and schemas (`.sql`, `.graphql`, `.proto`, `.prisma`, and more).

## 0.7.2

### Patch Changes

- Improve the bare `docmap` command when the CLI is run as a global binary.

## 0.7.1

### Patch Changes

- 592cd51: A bare `docmap` now always prints the command list, even for large doc trees. Previously the command list appeared only on projects with fewer than 20 documents, hiding it from exactly the larger projects where navigating with the CLI matters most.

## 0.7.0

### Minor Changes

- Add a `-v`/`--version` flag that prints the docmap version.

## 0.6.4

### Patch Changes

- 22ba811: Rename the example placeholders in the help output and README from `topic-a`/`topic-b` to `dir-a`/`dir-b`.

## 0.6.3

### Patch Changes

- 1c6c16b: Improved the README setup instructions.

## 0.6.2

### Patch Changes

- Render help command lists inside fenced code blocks, and drop the listing "Tip" line.

## 0.6.1

### Patch Changes

- Clarify the help hint: run `--guide` before writing a new document or editing an existing one.

## 0.6.0

### Minor Changes

- 4396c78: Self-documenting CLI: add `--help`, `--guide`, and `--search`. Bare run lists recursively for small doc sets. No-lockfile fallback now suggests the package-runner form.

## 0.5.1

### Patch Changes

- Fixed escaping directory.

## 0.5.0

### Minor Changes

- 18f400e: Positional path arguments replace `--dir` / `--read`.

## 0.4.4

### Patch Changes

- Upgraded package metadata

## 0.4.3

### Patch Changes

- Improved documentation

## 0.4.2

### Patch Changes

- First version in changelog
