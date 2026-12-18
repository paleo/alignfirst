// Line 1 of a file holds the opening `---` of its frontmatter.
const FRONTMATTER_FIRST_LINE = 2;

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

/**
 * The frontmatter parsing approach is derived from OpenClaw's docs-list script.
 * See https://github.com/openclaw/openclaw/ (MIT, © 2025 Peter Steinberger).
 */
export function extractMetadata(content: string): Metadata {
  const metadata: Metadata = {
    title: undefined,
    summary: undefined,
    readWhen: [],
    skipSizeCheck: false,
    lines: { summary: undefined, readWhen: [] },
    error: undefined,
  };
  if (!content.startsWith("---")) return metadata;

  const closingIndex = content.indexOf("\n---", 3);
  if (closingIndex === -1) return { ...metadata, error: "Unterminated frontmatter" };

  const block = content.slice(4, closingIndex);
  let collectingReadWhen = false;

  block.split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    const fileLine = FRONTMATTER_FIRST_LINE + index;

    if (trimmed.startsWith("- ") && collectingReadWhen) {
      metadata.readWhen.push(trimmed.slice(2).trim());
      metadata.lines.readWhen.push(fileLine);
      return;
    }

    const colonIndex = trimmed.indexOf(":");
    if (colonIndex === -1) return;
    const key = trimmed.slice(0, colonIndex).trim();
    const value = trimmed.slice(colonIndex + 1).trim();

    collectingReadWhen = key === "read_when";
    if (collectingReadWhen) return;

    const stripped = value.replace(/^["']|["']$/g, "");
    if (key === "title") {
      metadata.title = stripped;
    } else if (key === "summary") {
      metadata.summary = stripped;
      metadata.lines.summary = fileLine;
    } else if (key === "skip_size_check") {
      metadata.skipSizeCheck = value === "true";
      if (!metadata.skipSizeCheck) metadata.error = "Invalid skip_size_check: expected true";
    }
  });

  return metadata;
}

export function extractFallbackTitle(content: string): string | undefined {
  const body = stripFrontmatter(content);
  const lines = body.split("\n");

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    if (inFence) {
      const trimmed = line.trim();
      if (
        trimmed.length >= fenceLen &&
        [...new Set(trimmed)].length === 1 &&
        trimmed[0] === fenceChar
      ) {
        inFence = false;
      }
      continue;
    }

    const fenceMatch = line.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      continue;
    }

    const headingMatch = line.match(/^# (.+)/);
    if (headingMatch) {
      return headingMatch[1].trim();
    }
  }

  return undefined;
}

export function stripFrontmatter(content: string): string {
  const body = splitBody(content);
  return body.firstLine === 1 ? content : body.text.replace(/^\n+/, "");
}

/** The text after the frontmatter, whole when the frontmatter is missing or unterminated. */
export function splitBody(content: string): Body {
  const closingIndex = content.startsWith("---") ? content.indexOf("\n---", 3) : -1;
  if (closingIndex === -1) return { text: content, firstLine: 1 };
  const end = closingIndex + 4;
  return { text: content.slice(end), firstLine: countLines(content.slice(0, end)) + 1 };
}

export function countLines(text: string): number {
  return text.split("\n").length - 1;
}
