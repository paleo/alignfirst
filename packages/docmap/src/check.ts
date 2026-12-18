import { type Dirent, readdirSync } from "node:fs";
import { basename, join, posix, relative, sep } from "node:path";
import { findLinks, type ParsedDocument } from "./document.js";
import { displayPath, isDirectory, isListable, isMarkdown, validateName } from "./formatter.js";
import { extractFallbackTitle } from "./parser.js";
import { type BaseMeasure, renderRatchet, renderReport, type ReportedDocument } from "./report.js";
import {
  historyPatterns,
  isAboveCeiling,
  isAboveThreshold,
  type ScoreContext,
  scoreDocument,
} from "./score.js";
import { openCommitTree, openDiskTree, type ReferenceRoot, type Tree } from "./tree.js";

const LINK_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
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
  ticketIdPattern: string | undefined;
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
  tree: Tree;
}

/** The errors, then the ratchet when the request has a base commit. */
export function checkDocs(request: CheckRequest): CheckOutcome {
  const inspection = inspectDocs(request);
  const errorLines = inspection.errors.map(formatIssue);
  if (request.baseCommit === undefined) {
    return { lines: errorLines, failed: errorLines.length > 0 };
  }
  const context = scoreContext(request, inspection.tree);
  const documents = scoreAll(inspection.documents, context);
  const baseTree = openCommitTree(request.referenceRoot.path, request.baseCommit, inspection.tree);
  const baseContext = { ...context, tree: baseTree };
  const { threshold } = request;
  // The base tree is read only for the documents that the ratchet may fail.
  const comparisons = inspection.documents
    .map((inspected, index) => ({ path: inspected.path, document: documents[index] }))
    .filter(
      ({ document }) =>
        isAboveThreshold(document.scored, threshold) || isAboveCeiling(document.scored),
    )
    .map(({ path, document }) => ({ document, base: measureBase(path, baseContext) }));
  const worse = comparisons.filter(
    ({ document, base }) =>
      isAboveThreshold(document.scored, threshold) && document.scored.score > base.score,
  );
  const grown = comparisons.filter(
    ({ document, base }) =>
      isAboveCeiling(document.scored) && document.scored.characters > base.characters,
  );
  return {
    lines: [...errorLines, ...renderRatchet(documents, worse, grown, threshold)],
    failed: errorLines.length > 0 || worse.length > 0 || grown.length > 0,
  };
}

/** The errors, then the scores. With targets, every penalty of the given documents. */
export function reportDocs(request: CheckRequest): string[] {
  const inspection = inspectDocs(request);
  const documents = scoreAll(inspection.documents, scoreContext(request, inspection.tree));
  const detailed = request.targets.some((target) => target !== "");
  return [
    ...inspection.errors.map(formatIssue),
    ...renderReport(documents, { threshold: request.threshold, detailed }),
  ];
}

function formatIssue(issue: CheckIssue): string {
  return `${issue.path}: ${issue.message}`;
}

function scoreContext(request: CheckRequest, tree: Tree): ScoreContext {
  return { tree, historyPatterns: historyPatterns(request.ticketIdPattern) };
}

function scoreAll(documents: InspectedDocument[], context: ScoreContext): ReportedDocument[] {
  return documents.map(({ displayPath, document }) => ({
    displayPath,
    scored: scoreDocument(document, context),
  }));
}

/** A document absent at the base has a base score of 0 and 0 characters. */
function measureBase(path: string, context: ScoreContext): BaseMeasure {
  const doc = context.tree.documentOf(path);
  if (!doc) return { score: 0, characters: 0 };
  return { score: scoreDocument(doc, context).score, characters: doc.characters };
}

// One pass reads each document once, for the structural errors, the dead links and the score.
function inspectDocs(request: CheckRequest): Inspection {
  const { baseDir } = request;
  const inspection: Inspection = {
    errors: [],
    documents: [],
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
    for (const message of documentErrors(path, document, inspection.tree)) {
      inspection.errors.push({ path: shown, message });
    }
    inspection.documents.push({ displayPath: shown, path, document });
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
      const nameError = validateName(entry.name);
      if (nameError && !seen.has(rel)) {
        inspection.errors.push({ path: displayPath(request.prefix, rel), message: nameError });
      }
      seen.add(rel);
      walk(rel);
    }
  };

  for (const target of request.targets) {
    if (isDirectory(join(baseDir, target))) walk(target);
    else inspectFile(target);
  }
  return inspection;
}

function treePath(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join("/");
}

function documentErrors(path: string, document: ParsedDocument, tree: Tree): string[] {
  const { metadata, content } = document;
  const errors: string[] = [];
  if (metadata.error) errors.push(metadata.error);
  if (!(metadata.title ?? extractFallbackTitle(content))) errors.push("Missing title");
  for (const block of document.blocks) {
    for (const link of findLinks(block)) {
      const problem = findDeadLink(link.target, path, tree);
      if (problem) errors.push(`Dead link on line ${link.line}: ${link.target} (${problem})`);
    }
  }
  return errors;
}

function findDeadLink(target: string, path: string, tree: Tree): string | undefined {
  if (LINK_SCHEME.test(target) || LINK_PLACEHOLDER.test(target)) return;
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
