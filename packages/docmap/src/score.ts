import { posix } from "node:path";
import {
  type Block,
  CODE_SPAN,
  countProseWords,
  isProse,
  type LineLocator,
  lineLocator,
  maskCodeSpans,
  type ParsedDocument,
} from "./document.js";
import type { Metadata } from "./parser.js";
import type { Tree } from "./tree.js";

/** Above this many characters, a harness truncates the output of a command that reads the file. */
export const CEILING_CHARACTERS = 30_000;

const SIZE_FREE_WORDS = 1500;
const SIZE_WORDS_PER_POINT = 25;
const SENTENCE_MAX_WORDS = 25;
const SENTENCE_WORDS_PER_POINT = 25;
const PARAGRAPH_MAX_SENTENCES = 6;
const NARRATION_MIN_WORDS = 30;
const NARRATION_MAX_SPANS_PER_100_WORDS = 12;
const HISTORY_POINTS = 1;
const HISTORY_WORDS = /\b(?:formerly|previously)\b/gi;
const SUMMARY_MAX_WORDS = 25;
const SUMMARY_WORDS_PER_POINT = 10;
const READ_WHEN_MAX_ITEMS = 6;
const READ_WHEN_ITEM_MAX_WORDS = 15;
const DEAD_REFERENCE_POINTS = 2;
const EXCERPT_WORDS = 8;
// A number alone is no ticket ID, even when the ticket pattern matches it.
const BARE_NUMBER = /^\d+$/;
// A `$` at the end of a pattern, unless a backslash escapes it.
const END_ANCHOR = /(?<!\\)((?:\\\\)*)\$$/;

// A sentence ends on `.`, `!` or `?`, closing marks included, before whitespace and an uppercase
// letter, a backtick, a quote or a bracket. It also ends before a lowercase letter, since a
// sentence may start with a command name, but then neither after a number nor after `etc.`.
// An abbreviation ends none. A colon or a semicolon ends none either: a chain of clauses is one
// long sentence.
const CLOSING_MARKS = String.raw`[)\]"'»”’*_]*`;
const SENTENCE_BREAK = new RegExp(
  String.raw`(?<=[.!?]${CLOSING_MARKS})(?<!\b(?:e\.g|i\.e|vs|cf|ex)\.${CLOSING_MARKS})\s+` +
    String.raw`(?:(?=[*_]*[\p{Lu}\x60"'«“‘([])` +
    String.raw`|(?<!\b(?:\d+|etc|excl)\.${CLOSING_MARKS}\s+)(?=\p{Ll}))`,
  "gu",
);
// A path with a file extension. A span that holds whitespace, `*`, `<`, `{` or `$` is a command
// or a pattern.
const FILE_PATH = /^[^\s*<{$]+\/[^\s*<{$/]*\.[A-Za-z0-9]+$/;

export interface ScoredDocument {
  words: number;
  characters: number;
  skipSizeCheck: boolean;
  score: number;
  penalties: Penalty[];
}

export interface Penalty {
  line: number;
  kind: PenaltyKind;
  points: number;
  detail: string;
}

export type PenaltyKind =
  | "size"
  | "longSentence"
  | "longParagraph"
  | "codeNarration"
  | "history"
  | "frontmatter"
  | "deadReference";

export interface ScoreContext {
  /** The tree that the code-span paths resolve in. */
  tree: Tree;
  /** A code-span path is checked when its first segment is one of them. */
  topLevelDirectories: Set<string>;
  historyPatterns: RegExp[];
}

interface Sentence {
  line: number;
  text: string;
  words: number;
}

/** The history words, and the ticket IDs of an anchored pattern. */
export function historyPatterns(ticketIdPattern: string | undefined): RegExp[] {
  if (ticketIdPattern === undefined) return [HISTORY_WORDS];
  const unanchored = ticketIdPattern.replace(/^\^/, "").replace(END_ANCHOR, "$1");
  // Lookarounds, not `\b`: a pattern may start or end with a symbol.
  return [HISTORY_WORDS, new RegExp(String.raw`(?<!\w)(?:${unanchored})(?!\w)`, "g")];
}

export function isAboveThreshold({ score }: ScoredDocument, threshold: number): boolean {
  return score > threshold;
}

export function isAboveCeiling({ skipSizeCheck, characters }: ScoredDocument): boolean {
  return !skipSizeCheck && characters > CEILING_CHARACTERS;
}

export function scoreDocument(doc: ParsedDocument, context: ScoreContext): ScoredDocument {
  const { skipSizeCheck } = doc.metadata;
  const penalties = [
    ...(skipSizeCheck ? [] : sizePenalties(doc.words)),
    ...frontmatterPenalties(doc.metadata),
    ...doc.blocks.flatMap((block) => blockPenalties(block, context)),
  ];
  const score = penalties.reduce((total, { points }) => total + points, 0);
  return { words: doc.words, characters: doc.characters, skipSizeCheck, score, penalties };
}

function sizePenalties(words: number): Penalty[] {
  const points = Math.floor((words - SIZE_FREE_WORDS) / SIZE_WORDS_PER_POINT);
  if (points <= 0) return [];
  return [{ line: 1, kind: "size", points, detail: `${words} words in the body` }];
}

function frontmatterPenalties({ summary, readWhen, lines }: Metadata): Penalty[] {
  return [
    ...summaryPenalties(summary, lines.summary),
    ...readWhenPenalties(readWhen, lines.readWhen),
  ];
}

function summaryPenalties(summary: string | undefined, line: number | undefined): Penalty[] {
  if (summary === undefined || line === undefined) return [];
  const words = countProseWords(maskCodeSpans(summary));
  const points = Math.floor((words - SUMMARY_MAX_WORDS) / SUMMARY_WORDS_PER_POINT);
  if (points <= 0) return [];
  return [{ line, kind: "frontmatter", points, detail: `summary of ${words} words` }];
}

function readWhenPenalties(items: string[], lines: number[]): Penalty[] {
  const penalties: Penalty[] = [];
  const extra = items.length - READ_WHEN_MAX_ITEMS;
  if (extra > 0) {
    const detail = `${items.length} read_when items`;
    penalties.push({ line: lines[0], kind: "frontmatter", points: extra, detail });
  }
  items.forEach((item, index) => {
    const words = countProseWords(maskCodeSpans(item));
    if (words <= READ_WHEN_ITEM_MAX_WORDS) return;
    const detail = `read_when item of ${words} words: ${excerpt(item)}`;
    penalties.push({ line: lines[index], kind: "frontmatter", points: 1, detail });
  });
  return penalties;
}

// Sentence and paragraph penalties read prose only: no table or heading.
function blockPenalties(block: Block, context: ScoreContext): Penalty[] {
  const lineAt = lineLocator(block);
  const references = deadReferencePenalties(block, lineAt, context);
  if (!isProse(block)) return references;
  const sentences = splitSentences(block, lineAt);
  return [
    ...sentences.flatMap((sentence) => longSentencePenalties(sentence)),
    ...longParagraphPenalties(block, sentences),
    ...codeNarrationPenalties(block, sentences),
    ...historyPenalties(block, lineAt, context.historyPatterns),
    ...references,
  ];
}

function splitSentences({ text }: Block, lineAt: LineLocator): Sentence[] {
  const masked = maskCodeSpans(text);
  const starts = [0, ...[...masked.matchAll(SENTENCE_BREAK)].map((match) => match.index)];
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? text.length;
    const leadingBlank = Math.max(masked.slice(start, end).search(/\S/), 0);
    return {
      line: lineAt(start + leadingBlank),
      text: text.slice(start, end).trim(),
      words: countProseWords(masked.slice(start, end)),
    };
  });
}

function longSentencePenalties({ line, text, words }: Sentence): Penalty[] {
  if (words <= SENTENCE_MAX_WORDS) return [];
  const points = 1 + Math.floor((words - SENTENCE_MAX_WORDS) / SENTENCE_WORDS_PER_POINT);
  return [{ line, kind: "longSentence", points, detail: `${words} words: ${excerpt(text)}` }];
}

function excerpt(text: string): string {
  const tokens = text.split(/\s+/);
  const shown = tokens.slice(0, EXCERPT_WORDS).join(" ");
  return tokens.length > EXCERPT_WORDS ? `"${shown}…"` : `"${shown}"`;
}

function longParagraphPenalties({ line }: Block, sentences: Sentence[]): Penalty[] {
  const points = sentences.length - PARAGRAPH_MAX_SENTENCES;
  if (points <= 0) return [];
  return [{ line, kind: "longParagraph", points, detail: `${sentences.length} sentences` }];
}

// A paragraph dense in code spans narrates the code.
function codeNarrationPenalties({ line, text }: Block, sentences: Sentence[]): Penalty[] {
  const words = sentences.reduce((total, sentence) => total + sentence.words, 0);
  if (words < NARRATION_MIN_WORDS) return [];
  const spans = [...text.matchAll(CODE_SPAN)].length;
  if (spans * 100 <= NARRATION_MAX_SPANS_PER_100_WORDS * words) return [];
  const detail = `${spans} code spans in ${words} words`;
  return [{ line, kind: "codeNarration", points: 1, detail }];
}

function historyPenalties({ text }: Block, lineAt: LineLocator, patterns: RegExp[]): Penalty[] {
  return patterns
    .flatMap((pattern) => [...text.matchAll(pattern)])
    .filter((match) => !BARE_NUMBER.test(match[0]))
    .map(
      (match): Penalty => ({
        line: lineAt(match.index),
        kind: "history",
        points: HISTORY_POINTS,
        detail: `"${match[0]}"`,
      }),
    );
}

function deadReferencePenalties(
  { text }: Block,
  lineAt: LineLocator,
  context: ScoreContext,
): Penalty[] {
  return [...text.matchAll(CODE_SPAN)]
    .filter((match) => isDeadPath(match[2].trim(), context))
    .map(
      (match): Penalty => ({
        line: lineAt(match.index),
        kind: "deadReference",
        points: DEAD_REFERENCE_POINTS,
        detail: `\`${match[2].trim()}\` matches no file`,
      }),
    );
}

// A bare file name is not checked: it would match by accident, or not at all. The first segment
// must be a top-level directory of the tree.
function isDeadPath(span: string, { tree, topLevelDirectories }: ScoreContext): boolean {
  if (!FILE_PATH.test(span)) return false;
  const path = posix.normalize(span);
  if (!topLevelDirectories.has(path.split("/")[0])) return false;
  return tree.kindOf(path) === undefined && !tree.isIgnored(path);
}
