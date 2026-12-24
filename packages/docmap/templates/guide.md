# Authoring Documentation

All project documentation lives in the `docs/` directory. The `docmap` CLI lets humans and AI agents discover and read documents without leaving the terminal.

## Browsing with the CLI

Targets are positional paths; the CLI classifies each by inspecting the filesystem (directory → list, file → read). Pass several at once. The `docs/` prefix shown in listings is optional on input.

```bash
{{COMMANDS}}
```

## Workflow

1. **Understand the subject** — clarify what to document. Ask the user if unclear.
2. **Decide whether a document changes** — the default for a change is no document change.
3. **Determine placement** — scan the existing documents (`{{PM_ARGS}} --recursive`). An existing section comes before a new one, and an existing document before a new file. Discuss if unclear.
4. **Write** — follow the rules below.
5. **Check** — run `{{PM_ARGS}} --check` and fix every error. Then run `{{PM_ARGS}} --report <path>` on the document and fix what it lists. For a size penalty, see [Editing](#editing).

## What a Document Holds

The code is the source of truth. A document is an aggregate of it: it stores the concepts, so that a reader does not derive them from the code again.

The reader is an experienced newcomer, a human or an agent: technically capable, unfamiliar with this project. Their attention is limited. A document spends it on what matters.

### When a sentence is justified

A sentence earns its place in one of two ways:

- It generalizes: it states what several places of the code have in common, or how they work together.
- It says what the code cannot say: a reason, a constraint from outside, a procedure to follow, the meaning of a word.

State a reason only when a source states it. Never infer one.

A sentence that describes one function, one route, one field or one status repeats the code. Point to the file or the symbol instead.

For each sentence, name the reader who would miss it, and what finding it in the code would cost them.

### One home per fact

| Fact | Home |
| --- | --- |
| What a function, a route, a type, a status or a table does | The code |
| What changed, and when | Git and the pull request |
| Why one line is written this way | A comment beside the line, only when a reader would otherwise "fix" it wrongly |
| The map: where things live, where to start | The document |
| The model: the concepts and their relations | The document |
| The reasons, and the invariants that span modules | The document |
| The procedures: the steps of a recurring task | The document |
| The vocabulary | The document |
| A fact that another document holds | That document; link to it |

A fact whose home is elsewhere leaves the documentation. It is not moved to another document.

### The aggregate exception

A document copies a fact of the code only when both conditions hold: the derivation is costly, such as a flow across many files, and the fact is stable. The copy stays at the level of the concept: the steps of the flow, never the parameters of its functions.

### What a document leaves out

- History: former names, former behaviors, ticket IDs.
- The delta of a ticket.
- The lists the code already holds: routes, fields, enum values, error codes. Name the file that holds the list.
- The detail of one function. A reader who needs it asks for an explanation generated from the code, and discards it afterwards.
- Obvious information and generic best practices.

## Shape

A flow, a state machine or a relation between entities is a table or a diagram. Mermaid is the default for a diagram. Prose carries the reasons.

A code element appears as a pointer: the entry point of a module, the file that holds a list.

## Editing

Edit a document as you edit code. Reuse, adapt or generalize an existing section before adding one. Add a section only when no existing one can carry the idea.

A change of behavior inside an existing concept changes no document. Appending a clause, a table row or a `read_when` item for each ticket is the failure this guide exists to prevent.

When a document is too long, evict what has another home, sharpen the words, state each fact once, or split it by concept. Never cut a fact that belongs to it.

When you rewrite a document, check each statement you keep against the code.

## Records

A record is a dated document that nobody rewrites: an architecture decision, an audit report, a postmortem. The rules of [What a Document Holds](#what-a-document-holds) do not bind it.

A record lives under a record directory of the docs root, at any depth. The record directories are `decisions` and `reports` by default. `{{PM_ARGS}} --record-dir <dir>` replaces them, and the flag repeats. Under the `alignfirst` CLI, `docmap.recordDirs` in `alignfirst.json` replaces them too.

## File and Directory Naming

- Use **lowercase-with-dashes** (kebab-case) for new files and directories.
- Uppercase is allowed (e.g. `RELEASING.md`).
- Names must be **shell-safe**: no spaces, quotes, or special characters. Verify with `{{PM_ARGS}} --check`.
- Write prose as Markdown (`.md`). docmap also lists other readable text formats — plain text, diagrams-as-text (`.dsl`, `.mermaid`), data (`.json`, `.yaml`, `.csv`), and schemas (`.sql`, `.graphql`, `.proto`) — so a text asset like `docs/architecture/c4-model.dsl` shows up beside your docs. Config templates such as `.env.example` are included; binary formats (PDF, images) are not listed, but they may still be added and referenced from a Markdown document — that is fine.
- Use short, descriptive names.
- Group related documents into subdirectories; nesting is allowed.

## YAML Frontmatter

`.md` files may start with a YAML frontmatter block. Add it when it adds value, especially when the filename or heading alone is not explicit enough. It is optional; when absent, the CLI falls back to the first `# heading` for the title.

| Field | Required | Description |
| --- | --- | --- |
| `title` | No | Display name shown in listings. Falls back to the first `# heading` when absent. |
| `summary` | No | One short sentence. Omit when the title already makes the purpose obvious. |
| `read_when` | No | A YAML list of few, short hints. Each names a concept or a situation, never one feature, and completes: *"Read this document when you are…"* |
| `skip_size_check` | No | `true` exempts the document from the size checks. See [Checking](#checking). |

## Document Body

After the closing `---`, write standard Markdown: headings, code blocks, tables, lists as needed.

```markdown
---
title: Your Title Here
summary: A one-sentence description of what this document covers.
read_when:
  - first situation when this document is useful
  - second situation
---

# Your Title Here

Start your content here…
```

## Checking

`{{PM_ARGS}} --check` reports the errors: an unsafe name, a broken frontmatter, an invalid `skip_size_check`, a missing title, a link to a missing file or heading. They apply to every document, records included.

`{{PM_ARGS}} --report` scores each document. A score adds penalties: a long body, long sentences, long paragraphs, paragraphs dense in code spans, history words, a long `summary`, many or long `read_when` items, paths that match no file. `{{PM_ARGS}} --report <path>` lists every penalty of a document. A [record](#records) is listed without a score.

`{{PM_ARGS}} --check --base <ref>` also fails when a document got worse than at the merge base with `<ref>`: a document above the score threshold scores higher, or a document above 30,000 characters grew. It skips the records.

The score threshold defaults to 20. `--threshold <n>` sets it. Under the `alignfirst` CLI, `docmap.scoreThreshold` in `alignfirst.json` sets it too.

The size penalty counts one point per 25 words above 1,500. With the default threshold, size alone fails a document at about 2,000 words. An agent reads a document through a command, and its harness truncates a long output: a document above 30,000 characters is beyond that limit. [Editing](#editing) holds the reaction to a document that is too long.

`skip_size_check: true` exempts a document from the size penalty and from the 30,000-character limit. It is for a document whose size is no debt, such as generated or reference material. Add it only when the user asks.
