---
title: Writing a Changeset
summary: How to write a Changesets file — the packages, the bump, the entry.
read_when:
  - writing a changeset
---

# Writing a Changeset

Write the file directly. `npm run changeset` is the interactive equivalent, for humans.

1. **Identify the modified packages.** `packages/<name>/` holds `@alignfirst/<name>`, except `packages/alignfirst/`, which holds `alignfirst`. Include only the packages with source changes. A skill source, under `packages/alignfirst/templates/skills/`, belongs to `alignfirst`: the CLI installs the skills from it. A change outside `packages/` releases nothing.

   ```sh
   git diff main --name-only
   git status --short        # include uncommitted files
   ```

2. **Gather context from the ticket directory.** Find it with `alignfirst ticket <id>`. Read its summary files (`*.summary.md`) and its spec.

3. **Choose the bump** of each package:
   - `patch` — bug fixes, refactors, internal changes
   - `minor` — new features, new API surface
   - `major` — breaking changes

4. **Write the file** in `.changeset/`, under a short kebab-case name:

   ```markdown
   ---
   "alignfirst": minor
   ---

   One-line summary of the change (past tense).
   ```

The entry becomes the changelog line of the package: write it for a consumer of that package.

Consumers pin these packages with `~`: a `patch` stays within their range, and a `minor` or a `major` reaches them only when they bump it.
