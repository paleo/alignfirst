import { type Dirent, readdirSync } from "node:fs";
import { basename, join, posix, relative, sep } from "node:path";
import { findLinks, type ParsedDocument } from "./document.js";
import { displayPath, isDirectory, isListable, isMarkdown, validateName } from "./formatter.js";
import { extractFallbackTitle } from "./parser.js";
import { renderRatchet, renderReport, type ReportedDocument } from "./report.js";
import {
  historyPatterns,
  isAboveCeiling,
  isAboveThreshold,
  type ScoreContext,
  type ScoredDocument,
  scoreDocument,
} from "./score.js";
import {
  findRenames,
  openCommitTree,
  openDiskTree,
  type ReferenceRoot,
  type Tree,
} from "./tree.js";

// A scheme or a scheme-relative `//host` makes a link external.
const EXTERNAL_LINK = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const LINK_PLACEHOLDER = /[*<{$]/;

export interface CheckRequest {
  /** The docs root, absolute and real. */
  baseDir: string;
  /** The display prefix of the paths. */
  prefix: string;
  /** Files or directories relative to the docs root; `""` is the docs root. */
  targets: string[];
  referenceRoot: ReferenceRoot;
  threshold: number;
  /** The directories of records, relative to the docs root. */
  recordDirs: string[];
  ticketIdPattern: string | undefined;
  /** Leaves the dead links unreported. */
  skipLinkCheck: boolean;
  /** The command that prints the procedure to rewrite the documents, for the report. */
  rewriteProcedureCommand: string | undefined;
  /** The base commit of the ratchet; omit for no ratchet. */
  baseCommit?: string;
}

export interface CheckIssue {
  path: string;
  message: string;
}

export interface CheckOutcome {
  lines: string[];
  failed: boolean;
}

interface InspectedDocument {
  displayPath: string;
  /** The path relative to the reference root. */
  path: string;
  document: ParsedDocument;
}

interface Inspection {
  errors: CheckIssue[];
  documents: InspectedDocument[];
  /** The display paths of the records. */
  records: string[];
  tree: Tree;
}

/** The errors, then the ratchet when the request has a base commit. */
export function checkDocs(request: CheckRequest): CheckOutcome {
  const inspection = inspectDocs(request);
  const errorLines = inspection.errors.map(formatIssue);
  if (request.baseCommit === undefined) {
    return { lines: errorLines, failed: errorLines.length > 0 };
  }
  const ratchet = runRatchet(request, request.baseCommit, inspection);
  return {
    lines: [...errorLines, ...ratchet.lines],
    failed: errorLines.length > 0 || ratchet.failed,
  };
}

function runRatchet(
  request: CheckRequest,
  baseCommit: string,
  inspection: Inspection,
): CheckOutcome {
  const root = request.referenceRoot.path;
  const { tree } = inspection;
  const baseTree = openCommitTree(root, baseCommit, tree);
  // A directory present on one side only keeps its code-span paths checked on both.
  const topLevelDirectories = new Set([
    ...tree.topLevelDirectories(),
    ...baseTree.topLevelDirectories(),
  ]);
  const patterns = historyPatterns(request.ticketIdPattern);
  const context = { tree, topLevelDirectories, historyPatterns: patterns };
  const baseContext = { ...context, tree: baseTree };
  const documents = scoreAll(inspection.documents, context);
  const { threshold } = request;
  // The base tree is read only for the documents that the ratchet may fail.
  const candidates = inspection.documents
    .map((inspected, index) => ({ path: inspected.path, document: documents[index] }))
    .filter(
      ({ document }) =>
        isAboveThreshold(document.scored, threshold) || isAboveCeiling(document.scored),
    );
  const renames = candidates.length > 0 ? findRenames(root, baseCommit) : new Map<string, string>();
  const comparisons = candidates.map(({ path, document }) => ({
    document,
    base: scoreBase(renames.get(path) ?? path, baseContext),
  }));
  const worse = comparisons.filter(
    ({ document, base }) =>
      isAboveThreshold(document.scored, threshold) && document.scored.score > base.score,
  );
  const grown = comparisons.filter(
    ({ document, base }) =>
      isAboveCeiling(document.scored) && document.scored.characters > base.characters,
  );
  return {
    lines: renderRatchet(documents, worse, grown, threshold),
    failed: worse.length > 0 || grown.length > 0,
  };
}

/** The errors, then the scores. With targets, every penalty of the given documents. */
export function reportDocs(request: CheckRequest): string[] {
  const inspection = inspectDocs(request);
  const { tree } = inspection;
  const context: ScoreContext = {
    tree,
    topLevelDirectories: tree.topLevelDirectories(),
    historyPatterns: historyPatterns(request.ticketIdPattern),
  };
  const documents = scoreAll(inspection.documents, context);
  const detailed = request.targets.some((target) => target !== "");
  return [
    ...inspection.errors.map(formatIssue),
    ...renderReport(documents, {
      threshold: request.threshold,
      detailed,
      records: inspection.records,
      rewriteProcedureCommand: request.rewriteProcedureCommand,
    }),
  ];
}

function formatIssue(issue: CheckIssue): string {
  return `${issue.path}: ${issue.message}`;
}

function scoreAll(documents: InspectedDocument[], context: ScoreContext): ReportedDocument[] {
  return documents.map(({ displayPath, document }) => ({
    displayPath,
    scored: scoreDocument(document, context),
  }));
}

/** A document absent at the base counts as empty. */
function scoreBase(path: string, context: ScoreContext): ScoredDocument {
  const doc = context.tree.documentOf(path);
  if (!doc) return { words: 0, characters: 0, skipSizeCheck: false, score: 0, penalties: [] };
  return scoreDocument(doc, context);
}

// One pass reads each document once, for the structural errors, the dead links and the score.
function inspectDocs(request: CheckRequest): Inspection {
  const { baseDir } = request;
  const inspection: Inspection = {
    errors: [],
    documents: [],
    records: [],
    tree: openDiskTree(request.referenceRoot),
  };
  const seen = new Set<string>();

  const inspectFile = (rel: string) => {
    if (seen.has(rel) || !isListable(basename(rel))) return;
    seen.add(rel);
    const shown = displayPath(request.prefix, rel);
    const nameError = validateName(basename(rel));
    if (nameError) inspection.errors.push({ path: shown, message: nameError });
    if (!isMarkdown(basename(rel))) return;
    const path = treePath(request.referenceRoot.path, join(baseDir, rel));
    const document = inspection.tree.documentOf(path);
    if (!document) return;
    const errors = [
      ...structureErrors(document),
      ...(request.skipLinkCheck ? [] : deadLinkErrors(path, document, inspection.tree)),
    ];
    for (const message of errors) inspection.errors.push({ path: shown, message });
    if (isRecord(rel, request.recordDirs)) inspection.records.push(shown);
    else inspection.documents.push({ displayPath: shown, path, document });
  };

  const inspectDirectoryName = (rel: string) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const nameError = validateName(posix.basename(rel));
    if (nameError) {
      inspection.errors.push({ path: displayPath(request.prefix, rel), message: nameError });
    }
  };

  const walk = (relDir: string) => {
    let entries: Dirent<string>[];
    try {
      entries = readdirSync(join(baseDir, relDir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) {
        inspectFile(rel);
        continue;
      }
      inspectDirectoryName(rel);
      walk(rel);
    }
  };

  // The directories of a target are checked as in a walk of the whole tree.
  for (const target of request.targets) {
    const isTargetDirectory = isDirectory(join(baseDir, target));
    const segments = target === "" ? [] : target.split("/");
    const directoryCount = isTargetDirectory ? segments.length : segments.length - 1;
    for (let i = 1; i <= directoryCount; ++i) {
      inspectDirectoryName(segments.slice(0, i).join("/"));
    }
    if (isTargetDirectory) walk(target);
    else inspectFile(target);
  }
  return inspection;
}

function isRecord(rel: string, recordDirs: string[]): boolean {
  return recordDirs.some((dir) => rel.startsWith(`${dir}/`));
}

function treePath(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join("/");
}

function structureErrors({ metadata, content }: ParsedDocument): string[] {
  const errors: string[] = [];
  if (metadata.error) errors.push(metadata.error);
  if (!(metadata.title ?? extractFallbackTitle(content))) errors.push("Missing title");
  return errors;
}

function deadLinkErrors(path: string, document: ParsedDocument, tree: Tree): string[] {
  const errors: string[] = [];
  for (const block of document.blocks) {
    for (const link of findLinks(block)) {
      const problem = findDeadLink(link.target, path, tree);
      if (problem) errors.push(`Dead link on line ${link.line}: ${link.target} (${problem})`);
    }
  }
  return errors;
}

function findDeadLink(target: string, path: string, tree: Tree): string | undefined {
  if (EXTERNAL_LINK.test(target) || LINK_PLACEHOLDER.test(target)) return;
  const hash = target.indexOf("#");
  const linkedPath = decodeLinkPart(hash === -1 ? target : target.slice(0, hash));
  const anchor = hash === -1 ? "" : decodeLinkPart(target.slice(hash + 1));
  const resolved = linkedPath === "" ? path : resolveLinkedPath(linkedPath, path);
  if (resolved !== path) {
    const kind = tree.kindOf(resolved);
    if (kind === "directory") return;
    if (kind === undefined) return "no such file";
  }
  if (anchor === "" || !isMarkdown(posix.basename(resolved))) return;
  if (!tree.anchorsOf(resolved)?.has(anchor)) return "no such heading";
}

/** A malformed escape is read as written. */
function decodeLinkPart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** A link that starts with `/` resolves from the reference root. */
function resolveLinkedPath(linkedPath: string, fromPath: string): string {
  const resolved = linkedPath.startsWith("/")
    ? posix.normalize(linkedPath.slice(1))
    : posix.normalize(posix.join(posix.dirname(fromPath), linkedPath));
  return resolved.length > 1 ? resolved.replace(/\/$/, "") : resolved;
}
