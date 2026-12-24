import {
  CEILING_CHARACTERS,
  isAboveCeiling,
  isAboveThreshold,
  type Penalty,
  type PenaltyKind,
  type ScoredDocument,
} from "./score.js";

const PRINTED_PENALTIES = 5;
const RULES_HINT =
  "A penalty is a symptom: fix the document by the rules of `--guide`, not by the points. `--report <path>` lists every penalty.";
const SIZE_HINT =
  "For size: sharpen the words, remove duplicates, or split by concept. Never cut a fact to fit.";

export interface ReportedDocument {
  displayPath: string;
  scored: ScoredDocument;
}

/** A document of the working tree beside its score at the base. */
export interface Comparison {
  document: ReportedDocument;
  base: ScoredDocument;
}

export interface ReportOptions {
  threshold: number;
  /** Lists every penalty instead of the dead references only. */
  detailed: boolean;
  /** The display paths of the records. */
  records: string[];
  /** The command that prints the procedure to rewrite the documents. */
  rewriteProcedureCommand: string | undefined;
}

/**
 * One line per document by decreasing score, one per record, then the penalties, the ceiling and
 * the count. The report of the whole documentation ends with the advice for its documents above the
 * threshold or the ceiling.
 */
export function renderReport(documents: ReportedDocument[], options: ReportOptions): string[] {
  const records = options.records.toSorted((a, b) => a.localeCompare(b));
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
    ...records.map(formatRecordRow),
    ...section(penaltyLines),
    ...section(ceilingLines),
    "",
    countLine(
      documents,
      options.threshold,
      records.length > 0 ? [`${countOf(records.length, "record")} not scored`] : [],
    ),
    ...rewriteAdvice(documents, options),
  ];
}

function rewriteAdvice(documents: ReportedDocument[], options: ReportOptions): string[] {
  const { threshold, detailed, rewriteProcedureCommand } = options;
  const needsRewrite = ({ scored }: ReportedDocument) =>
    isAboveThreshold(scored, threshold) || isAboveCeiling(scored);
  if (detailed || !documents.some(needsRewrite)) return [];
  const advice =
    "Rewrite the documents above the threshold or the ceiling by the rules of `--guide`, heaviest first.";
  if (rewriteProcedureCommand === undefined) return [advice];
  return [`${advice} The procedure: \`${rewriteProcedureCommand}\`.`];
}

function formatScoreRow(doc: ReportedDocument): string {
  const { score, words, skipSizeCheck } = doc.scored;
  const columns = [String(score).padStart(5), String(words).padStart(5), doc.displayPath];
  if (skipSizeCheck) columns.push("(skip_size_check)");
  return [...columns, describeKinds(doc.scored.penalties)].join("  ").trimEnd();
}

function formatRecordRow(path: string): string {
  return ["-".padStart(5), "-".padStart(5), path, "(record)"].join("  ");
}

function describeKinds(penalties: Penalty[]): string {
  return [...sumPointsByKind(penalties)]
    .sort(([, a], [, b]) => b - a)
    .map(([kind, points]) => `${kind} ${points}`)
    .join(", ");
}

function sumPointsByKind(penalties: Penalty[]): Map<PenaltyKind, number> {
  const pointsByKind = new Map<PenaltyKind, number>();
  for (const { kind, points } of penalties) {
    pointsByKind.set(kind, (pointsByKind.get(kind) ?? 0) + points);
  }
  return pointsByKind;
}

function section(lines: string[]): string[] {
  return lines.length > 0 ? ["", ...lines] : [];
}

/** The documents that got worse than at the base, the count, then the advice. */
export function renderRatchet(
  documents: ReportedDocument[],
  worse: Comparison[],
  grown: Comparison[],
  threshold: number,
): string[] {
  const lines: string[] = [];
  let sizeRose = false;
  for (const { document, base } of worse) {
    const rises = findRises(document.scored, base);
    if (rises.has("size")) sizeRose = true;
    lines.push(
      `${document.displayPath}: score ${document.scored.score}, ${base.score} at the base: ${formatRises(rises)}. New penalties:`,
      ...formatNewPenalties(document, base, rises),
    );
  }
  for (const { document, base } of grown) {
    lines.push(
      `${document.displayPath}: ${formatCount(document.scored.characters)} characters, ${formatCount(base.characters)} at the base.`,
    );
  }
  const worseCount = new Set([...worse, ...grown].map(({ document }) => document)).size;
  return [
    ...lines,
    countLine(documents, threshold, [`${worseCount} got worse`]),
    ...(worse.length > 0 ? [RULES_HINT] : []),
    ...(sizeRose || grown.length > 0 ? [SIZE_HINT] : []),
  ];
}

/** The points that each kind gained against the base. */
function findRises(scored: ScoredDocument, base: ScoredDocument): Map<PenaltyKind, number> {
  const basePoints = sumPointsByKind(base.penalties);
  const rises = new Map<PenaltyKind, number>();
  for (const [kind, points] of sumPointsByKind(scored.penalties)) {
    const rise = points - (basePoints.get(kind) ?? 0);
    if (rise > 0) rises.set(kind, rise);
  }
  return rises;
}

function formatRises(rises: Map<PenaltyKind, number>): string {
  return [...rises]
    .sort(([, a], [, b]) => b - a)
    .map(([kind, rise]) => `${kind} +${rise}`)
    .join(", ");
}

/** The size first, with the size at the base, then the heaviest. */
function formatNewPenalties(
  document: ReportedDocument,
  base: ScoredDocument,
  rises: Map<PenaltyKind, number>,
): string[] {
  const added = findNewPenalties(document.scored, base).filter(({ kind }) => rises.has(kind));
  const size = added
    .filter(({ kind }) => kind === "size")
    .map((penalty) => ({ ...penalty, detail: `${penalty.detail}, ${base.words} at the base` }));
  const others = added.filter(({ kind }) => kind !== "size");
  return [...formatPenalties(document, size), ...formatPenalties(document, others)].slice(
    0,
    PRINTED_PENALTIES,
  );
}

/** The penalties absent at the base. A line moves: a kind and a detail identify a penalty. */
function findNewPenalties(scored: ScoredDocument, base: ScoredDocument): Penalty[] {
  const baseCounts = new Map<string, number>();
  for (const penalty of base.penalties) {
    const identity = identityOf(penalty);
    baseCounts.set(identity, (baseCounts.get(identity) ?? 0) + 1);
  }
  return scored.penalties.filter((penalty) => {
    const identity = identityOf(penalty);
    const count = baseCounts.get(identity) ?? 0;
    baseCounts.set(identity, count - 1);
    return count <= 0;
  });
}

function identityOf({ kind, detail }: Penalty): string {
  return `${kind} ${detail}`;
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

function countLine(
  documents: ReportedDocument[],
  threshold: number,
  extraCounts: string[],
): string {
  const heavy = documents.filter((doc) => isAboveThreshold(doc.scored, threshold)).length;
  const long = documents.filter((doc) => isAboveCeiling(doc.scored)).length;
  const counts = [
    `${countOf(documents.length, "document")} checked`,
    `${heavy} above the threshold of ${threshold}`,
    `${long} above the ceiling of ${formatCount(CEILING_CHARACTERS)} characters`,
    ...extraCounts,
  ];
  return `${counts.join(", ")}.`;
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}
