import { closesFence, extractMetadata, type Metadata, openingFence, splitBody } from "./parser.js";

export const CODE_SPAN = /(`+)([\s\S]+?)\1(?!`)/g;
// An inline link: its text, a destination, bare or in angle brackets, and an optional title. A
// bare destination may hold balanced parentheses, one level deep.
const INLINE_LINK =
  /!?\[([^\]]*)\]\(\s*(<[^>\n]*>|(?!<)(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/dg;
// A link reference definition. A label that starts with `^` is a footnote.
const DEFINITION =
  /^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>\n]*>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const ESCAPE = /\\([!-/:-@[-`{-~])/g;
const QUOTE_MARKER = /^\s*(?:>\s?)+/;
const TABLE_ROW = /^\s*\|/;
const HEADING = /^ {0,3}#{1,6}\s+/;
const CLOSING_HASHES = /\s+#+\s*$/;
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const WORD = /[\p{L}\p{N}]/u;
const HTML_ANCHOR = /<a\s+(?:id|name)="([^"]+)"/g;
const SLUG_REMOVED = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu;

export interface ParsedDocument {
  content: string;
  metadata: Metadata;
  /** The blocks of the body, fenced code excluded. */
  blocks: Block[];
  /** The words of the whole body, code blocks and tables included. */
  words: number;
  characters: number;
}

export interface Block {
  kind: BlockKind;
  /** The file line where the block starts. */
  line: number;
  /** The text of the block, quote markers, list marker and heading markers removed. */
  text: string;
}

export type BlockKind = "paragraph" | "listItem" | "heading" | "table" | "definition";

/** Gives the file line of a position in the text of a block. */
export type LineLocator = (index: number) => number;

export interface Link {
  line: number;
  target: string;
}

type LineKind = BlockKind | "blank" | "rule" | "fence" | "text";

/** Line endings are normalized: a CRLF checkout measures as its commit. */
export function parseDocument(raw: string): ParsedDocument {
  const content = raw.replaceAll("\r\n", "\n");
  const body = splitBody(content);
  return {
    content,
    metadata: extractMetadata(content),
    blocks: splitBlocks(body.text.split("\n"), body.firstLine),
    words: countWords(body.text),
    characters: content.length,
  };
}

// Fenced code gives no block. A table gives one block per row. A list item is its own paragraph.
// An underline turns the paragraph above it into a heading.
function splitBlocks(lines: string[], firstLine: number): Block[] {
  const blocks: Block[] = [];
  let fence: string | undefined;
  let openProse: Block | undefined;
  lines.forEach((quotedLine, index) => {
    const text = quotedLine.replace(QUOTE_MARKER, "");
    if (fence !== undefined) {
      if (closesFence(text, fence)) fence = undefined;
      return;
    }
    if (openProse?.kind === "paragraph" && SETEXT_UNDERLINE.test(text)) {
      openProse.kind = "heading";
      openProse = undefined;
      return;
    }
    const kind = classifyLine(text);
    // A definition cannot interrupt a paragraph.
    if ((kind === "text" || kind === "definition") && openProse) {
      openProse.text += `\n${text}`;
      return;
    }
    openProse = undefined;
    if (kind === "fence") fence = openingFence(text);
    if (kind === "blank" || kind === "rule" || kind === "fence") return;

    const block: Block = {
      kind: kind === "text" ? "paragraph" : kind,
      line: firstLine + index,
      text: blockText(kind, text),
    };
    if (isProse(block)) openProse = block;
    blocks.push(block);
  });
  return blocks;
}

function classifyLine(line: string): LineKind {
  if (line.trim() === "") return "blank";
  if (openingFence(line) !== undefined) return "fence";
  if (TABLE_ROW.test(line)) return "table";
  if (HEADING.test(line)) return "heading";
  if (RULE.test(line)) return "rule";
  if (LIST_MARKER.test(line)) return "listItem";
  if (DEFINITION.test(line)) return "definition";
  return "text";
}

function blockText(kind: LineKind, line: string): string {
  if (kind === "listItem") return line.replace(LIST_MARKER, "");
  if (kind === "heading") return line.replace(HEADING, "").replace(CLOSING_HASHES, "");
  return line;
}

export function isProse(block: Block): boolean {
  return block.kind === "paragraph" || block.kind === "listItem";
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => WORD.test(token)).length;
}

/**
 * Keeps the length of the text, so that a position in the masked text is a position in the text.
 * A masked span holds no whitespace: it counts as one word.
 */
export function maskCodeSpans(text: string): string {
  return text.replace(CODE_SPAN, (span) => `\`${"x".repeat(span.length - 2)}\``);
}

/** Takes a text whose code spans are masked: a link counts for its text. */
export function countProseWords(masked: string): number {
  return countWords(masked.replace(INLINE_LINK, "$1"));
}

/** The Markdown links of a block, outside its code spans and escapes, and its definition. */
export function findLinks(block: Block): Link[] {
  if (block.kind === "definition") {
    const match = DEFINITION.exec(block.text);
    return match ? [{ line: block.line, target: destination(match[1]) }] : [];
  }
  const masked = maskCodeSpans(block.text).replace(ESCAPE, "xx");
  const lineAt = lineLocator(block);
  return [...masked.matchAll(INLINE_LINK)].map((match) => {
    // The masked text keeps the positions of the text.
    const [start, end] = match.indices?.[2] ?? [match.index, match.index];
    return { line: lineAt(match.index), target: destination(block.text.slice(start, end)) };
  });
}

function destination(written: string): string {
  const bare = written.startsWith("<") ? written.slice(1, -1) : written;
  return bare.replace(ESCAPE, "$1");
}

export function lineLocator({ text, line }: Block): LineLocator {
  const newlines = [...text.matchAll(/\n/g)].map((match) => match.index);
  return (index) => {
    let low = 0;
    let high = newlines.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (newlines[middle] < index) low = middle + 1;
      else high = middle;
    }
    return line + low;
  };
}

/**
 * The anchors of a document, as GitHub computes them: the slug of each heading, numbered when it
 * repeats, and the explicit `<a id>` and `<a name>` anchors.
 */
export function collectAnchors(doc: ParsedDocument): Set<string> {
  const anchors = new Set(
    doc.blocks.flatMap((block) => [...block.text.matchAll(HTML_ANCHOR)].map(([, id]) => id)),
  );
  const seen = new Map<string, number>();
  for (const block of doc.blocks) {
    if (block.kind !== "heading") continue;
    const slug = slugify(block.text);
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

function slugify(heading: string): string {
  return heading
    .replace(INLINE_LINK, "$1")
    .replaceAll("\n", " ")
    .trim()
    .toLowerCase()
    .replace(SLUG_REMOVED, "")
    .replaceAll(" ", "-");
}
