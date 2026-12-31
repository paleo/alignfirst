const FENCE = /^\s*(`{3,}|~{3,})/;
const MARKER = "---";
const BULLET = "- ";

export interface Metadata {
  title: string | undefined;
  summary: string | undefined;
  readWhen: string[];
  /** `skip_size_check: true` exempts the document from the size checks. */
  skipSizeCheck: boolean;
  /** File lines of the `summary` and of each `read_when` item. */
  lines: MetadataLines;
  error: string | undefined;
}

export interface MetadataLines {
  summary: number | undefined;
  readWhen: number[];
}

export interface Body {
  text: string;
  /** The file line of the first line of `text`. */
  firstLine: number;
}

export function extractMetadata(content: string): Metadata {
  const metadata: Metadata = {
    title: undefined,
    summary: undefined,
    readWhen: [],
    skipSizeCheck: false,
    lines: { summary: undefined, readWhen: [] },
    error: undefined,
  };
  const closingMarker = findClosingMarker(content);
  if (closingMarker !== undefined) {
    // One character is dropped after the opening marker, normally its LF, so the lines count from 2.
    // Any other character leaves the rest of line 1 in the text, and shifts the numbers by one.
    readFrontmatter(content.slice(MARKER.length + 1, closingMarker), 2, metadata);
  } else if (content.startsWith(MARKER)) {
    metadata.error = "Unterminated frontmatter";
  }
  return metadata;
}

/** The index of the closing marker, when the frontmatter is complete. */
function findClosingMarker(content: string): number | undefined {
  if (!content.startsWith(MARKER)) return;
  const lineEnd = content.indexOf(`\n${MARKER}`, MARKER.length);
  if (lineEnd === -1) return;
  return lineEnd + 1;
}

function readFrontmatter(text: string, firstLine: number, metadata: Metadata): void {
  let inReadWhen = false;
  for (const [index, rawLine] of text.split("\n").entries()) {
    const line = rawLine.trim();
    const lineNumber = firstLine + index;
    if (inReadWhen && line.startsWith(BULLET)) {
      metadata.readWhen.push(line.slice(BULLET.length).trim());
      metadata.lines.readWhen.push(lineNumber);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    inReadWhen = key === "read_when";
    applyEntry(key, line.slice(colon + 1).trim(), lineNumber, metadata);
  }
}

function applyEntry(key: string, value: string, lineNumber: number, metadata: Metadata): void {
  switch (key) {
    case "title":
      metadata.title = unquote(value);
      break;
    case "summary":
      metadata.summary = unquote(value);
      metadata.lines.summary = lineNumber;
      break;
    case "skip_size_check":
      metadata.skipSizeCheck = value === "true";
      if (!metadata.skipSizeCheck) metadata.error = "Invalid skip_size_check: expected true";
      break;
  }
}

/** Removes one quote from each end. The two ends are independent: the quotes may be unpaired. */
function unquote(value: string): string {
  return value.replace(/^["']/, "").replace(/["']$/, "");
}

export function extractFallbackTitle(content: string): string | undefined {
  let fence: string | undefined;
  for (const line of stripFrontmatter(content).split("\n")) {
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined;
      continue;
    }
    fence = openingFence(line);
    if (fence !== undefined) continue;
    const headingMatch = line.match(/^# (.+)/);
    if (headingMatch) return headingMatch[1].trim();
  }
  return;
}

/** The marker of a line that opens a fenced code block. */
export function openingFence(line: string): string | undefined {
  return FENCE.exec(line)?.[1];
}

export function closesFence(line: string, fence: string): boolean {
  const marker = line.trim();
  return marker.length >= fence.length && marker === fence[0].repeat(marker.length);
}

export function stripFrontmatter(content: string): string {
  if (findClosingMarker(content) === undefined) return content;
  return splitBody(content).text.replace(/^\n+/, "");
}

/** The text after the frontmatter, whole when the frontmatter is missing or unterminated. */
export function splitBody(content: string): Body {
  const closingMarker = findClosingMarker(content);
  if (closingMarker === undefined) return { text: content, firstLine: 1 };
  return {
    text: content.slice(closingMarker + MARKER.length),
    firstLine: content.slice(0, closingMarker).split("\n").length,
  };
}
