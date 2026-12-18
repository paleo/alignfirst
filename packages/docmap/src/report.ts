import {
  CEILING_CHARACTERS,
  isAboveCeiling,
  isAboveThreshold,
  type Penalty,
  type ScoredDocument,
} from "./score.js";

const PRINTED_PENALTIES = 5;

export interface ReportedDocument {
  displayPath: string;
  scored: ScoredDocument;
}

/** A document of the working tree beside its measure at the base. */
export interface Comparison {
  document: ReportedDocument;
  base: BaseMeasure;
}

export interface BaseMeasure {
  score: number;
  characters: number;
}

export interface ReportOptions {
  threshold: number;
  /** Lists every penalty instead of the dead references only. */
  detailed: boolean;
}

/** One line per document by decreasing score, then the penalties, the ceiling and the count. */
export function renderReport(documents: ReportedDocument[], options: ReportOptions): string[] {
  const ranked = documents.toSorted(
    (a, b) => b.scored.score - a.scored.score || a.displayPath.localeCompare(b.displayPath),
  );
  const listed = options.detailed
    ? () => true
    : (penalty: Penalty) => penalty.kind === "deadReference";
  const penaltyLines = ranked.flatMap((doc) =>
    formatPenalties(doc, doc.scored.penalties.filter(listed)),
  );
  const ceilingLines = ranked
    .filter((doc) => isAboveCeiling(doc.scored))
    .map((doc) => `${doc.displayPath}  ${formatCount(doc.scored.characters)} characters`);
  return [
    "score  words  document",
    ...ranked.map(formatScoreRow),
    ...section(penaltyLines),
    ...section(ceilingLines),
    "",
    countLine(documents, options.threshold),
  ];
}

function formatScoreRow(doc: ReportedDocument): string {
  const { score, words, skipSizeCheck } = doc.scored;
  const columns = [String(score).padStart(5), String(words).padStart(5), doc.displayPath];
  if (skipSizeCheck) columns.push("(skip_size_check)");
  return [...columns, describeKinds(doc.scored.penalties)].join("  ").trimEnd();
}

function describeKinds(penalties: Penalty[]): string {
  const pointsByKind = new Map<string, number>();
  for (const { kind, points } of penalties) {
    pointsByKind.set(kind, (pointsByKind.get(kind) ?? 0) + points);
  }
  return [...pointsByKind]
    .sort(([, a], [, b]) => b - a)
    .map(([kind, points]) => `${kind} ${points}`)
    .join(", ");
}

function section(lines: string[]): string[] {
  return lines.length > 0 ? ["", ...lines] : [];
}

/** The documents that got worse than at the base, then the count. */
export function renderRatchet(
  documents: ReportedDocument[],
  worse: Comparison[],
  grown: Comparison[],
  threshold: number,
): string[] {
  const lines: string[] = [];
  for (const { document, base } of worse) {
    lines.push(
      `${document.displayPath}: score ${document.scored.score}, ${base.score} at the base. Heaviest penalties:`,
      ...formatPenalties(document, document.scored.penalties).slice(0, PRINTED_PENALTIES),
    );
  }
  for (const { document, base } of grown) {
    lines.push(
      `${document.displayPath}: ${formatCount(document.scored.characters)} characters, ${formatCount(base.characters)} at the base.`,
    );
  }
  const worseCount = new Set([...worse, ...grown].map(({ document }) => document)).size;
  const hints = [
    ...(worse.length > 0 ? ["List every penalty of a document with `--report <path>`."] : []),
    ...(grown.length > 0 ? ["Split a document that grew above the ceiling by concept."] : []),
  ];
  return [...lines, [countLine(documents, threshold, worseCount), ...hints].join(" ")];
}

/** The heaviest first. */
function formatPenalties(doc: ReportedDocument, penalties: Penalty[]): string[] {
  return penalties
    .toSorted((a, b) => b.points - a.points || a.line - b.line)
    .map(
      ({ line, kind, points, detail }) =>
        `${doc.displayPath}:${line}  ${kind}  ${points}  ${detail}`,
    );
}

function countLine(documents: ReportedDocument[], threshold: number, worse?: number): string {
  const heavy = documents.filter((doc) => isAboveThreshold(doc.scored, threshold)).length;
  const long = documents.filter((doc) => isAboveCeiling(doc.scored)).length;
  const counts = [
    `${documents.length} documents checked`,
    `${heavy} above the threshold of ${threshold}`,
    `${long} above the ceiling of ${formatCount(CEILING_CHARACTERS)} characters`,
    ...(worse === undefined ? [] : [`${worse} got worse`]),
  ];
  return `${counts.join(", ")}.`;
}

function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}
