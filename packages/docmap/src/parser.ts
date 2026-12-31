const FENCE = /^\s*(`{3,}|~{3,})/;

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
  throw new Error("Not implemented");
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
  throw new Error("Not implemented");
}

/** The text after the frontmatter, whole when the frontmatter is missing or unterminated. */
export function splitBody(content: string): Body {
  throw new Error("Not implemented");
}
