# Rewrite Existing Documents

Rewrite the documents that break the rules of `{{CMD}} docmap --guide`. The guide holds the rules, and this topic holds the procedure. The examples use `{{CMD}} docmap`; use the project's Docmap command (`{{CMD}} setup guide docmap`). Keep the `--root` and the `--threshold` of the report that led here in every command.

## 1. Rank

Run `{{CMD}} docmap --report`. It lists the documents by decreasing score, with the penalties of each, then the documents above the ceiling of 30,000 characters.

The score measures the form: the length, the sentences, the paragraphs, the density of code spans, the history words, the paths that match no file. The content escapes it: a short document that repeats the code scores 0. A low score clears no document.

The report is enough for the discussion: read no document yet.

## 2. Discuss

Present to the user:

- The count of documents, and how many are above the score threshold or the ceiling.
- The documents above the threshold or the ceiling, with their score.
- A proposed scope: these documents, or every document. Only the audit of step 3 finds a low-scoring document that repeats the code.
- A proposed order, the heaviest first, and the number of documents per change. A rewrite is reviewed document by document: keep each change small.

Obtain explicit approval before proceeding.

## 3. Rewrite

Read `{{CMD}} docmap --guide` once. Then, for each document:

1. Read the document, then the code it describes.
2. Audit it against the guide: name the home of each fact, and whether each sentence is justified.
3. Rewrite it. Evict what has another home, state the rest in the shape the guide gives, and check each statement you keep against the code.
4. Split it by concept when it is still too long.
5. Run `{{CMD}} docmap --check <paths>`, then `{{CMD}} docmap --report <paths>`, on the document and the files split from it. Fix what they list.

A fact that has no other home stays in the documentation: the rewrite never drops it to lower a score.

A statement that disagrees with the code is a finding. Report it to the user instead of choosing a side: the code may be the one at fault.

With many documents, delegate to parallel subagents, one per document. Give each subagent the path of its document and the steps above. A subagent edits only its document and the files it splits from it. Run the split of step 4 yourself when two documents may claim the same new file.

## 4. Verify

Run `{{CMD}} docmap --check` on the whole documentation, and repair the links that a split or a moved heading broke in the other documents. Then run `{{CMD}} docmap --report`.

Show the user, for each rewritten document:

- Its score before and after.
- What was evicted, by home: the code, Git, another document.
- The new documents that a split created.
- The findings.

## 5. Refresh the entry points

When a split or a rename changed a document that `AGENTS.md` or `CLAUDE.md` names, update the name there.
