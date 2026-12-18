import { countLines, extractMetadata, type Metadata, splitBody } from "./parser.js";

export const CODE_SPAN = /(`+)([\s\S]+?)\1(?!`)/g;
const LINK = /!?\[([^\]]*)\]\(([^)\s]+)\)/g;
const QUOTE_MARKER = /^\s*(?:>\s?)+/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|/;
const HEADING = /^#{1,6}\s+/;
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
  /** The text of the block, quote markers and list marker removed. */
  text: string;
}

export type BlockKind = "paragraph" | "listItem" | "heading" | "table";

export interface Link {
  line: number;
  target: string;
}

type LineKind = BlockKind | "blank" | "rule" | "fence" | "text";

export function parseDocument(content: string): ParsedDocument {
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
    const kind = classifyLine(text);
    if (kind === "text" && openProse) {
      openProse.text += `\n${text}`;
      return;
    }
    openProse = undefined;
    if (kind === "fence") fence = FENCE.exec(text)?.[1];
    if (kind === "blank" || kind === "rule" || kind === "fence") return;

    const block: Block = {
      kind: kind === "text" ? "paragraph" : kind,
      line: firstLine + index,
      text: kind === "listItem" ? text.replace(LIST_MARKER, "") : text,
    };
    if (isProse(block)) openProse = block;
    blocks.push(block);
  });
  return blocks;
}

function closesFence(line: string, fence: string): boolean {
  const marker = line.trim();
  return marker.length >= fence.length && marker === fence[0].repeat(marker.length);
}

function classifyLine(line: string): LineKind {
  if (line.trim() === "") return "blank";
  if (FENCE.test(line)) return "fence";
  if (TABLE_ROW.test(line)) return "table";
  if (HEADING.test(line)) return "heading";
  if (RULE.test(line)) return "rule";
  if (LIST_MARKER.test(line)) return "listItem";
  return "text";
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
  return countWords(masked.replace(LINK, "$1"));
}

/** The Markdown links of a block, outside its code spans. */
export function findLinks(block: Block): Link[] {
  return [...maskCodeSpans(block.text).matchAll(LINK)].map((match) => ({
    line: block.line + countLines(block.text.slice(0, match.index)),
    target: match[2],
  }));
}

/**
 * The anchors of a document, as GitHub computes them: the slug of each heading, numbered when it
 * repeats, and the explicit `<a id>` and `<a name>` anchors.
 */
export function collectAnchors(doc: ParsedDocument): Set<string> {
  const anchors = new Set([...doc.content.matchAll(HTML_ANCHOR)].map(([, id]) => id));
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
    .replace(HEADING, "")
    .replace(LINK, "$1")
    .trim()
    .toLowerCase()
    .replace(SLUG_REMOVED, "")
    .replaceAll(" ", "-");
}
