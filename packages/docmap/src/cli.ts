import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { type CheckRequest, checkDocs, reportDocs } from "./check.js";
import {
  type LaunchEvidence,
  invocationCommand,
  readLaunchEvidence,
  resolveInvocation,
} from "./invocation.js";
import {
  collectAllFiles,
  countFilesUpTo,
  formatDirectory,
  formatRecursive,
  isDirectory,
  isUnder,
  listDirectory,
  readDocFile,
  type FormatResult,
} from "./formatter.js";
import { searchDocs } from "./search.js";
import { findMergeBase, findReferenceRoot } from "./tree.js";

// A bare invocation over fewer listable files than this lists recursively by default.
const SMALL_SET_THRESHOLD = 20;

// Appended under the title when a listing target holds no documents, so an empty folder reads as
// deliberate rather than a silent, truncated listing.
const EMPTY_LISTING_NOTE = "_No documents here._";

const DEFAULT_SCORE_THRESHOLD = 20;
const DEFAULT_RECORD_DIRS = ["decisions", "reports"];
const USAGE_ERROR_CODE = 2;

export interface MainOptions {
  argv?: string[];
  stdout?: { write(s: string): void };
  stderr?: { write(s: string): void };
  cwd?: string;
  evidence?: LaunchEvidence;
  commands?: PackageManagerCommands;
  showRootCommandInShortHelp?: boolean;
  /** The score threshold of the project. `--threshold` wins. Defaults to 20. */
  scoreThreshold?: number;
  /**
   * The record directories of the project, relative to the docs root. `--record-dir` wins. Defaults
   * to `decisions` and `reports`.
   */
  recordDirs?: string[];
  /** Anchored regular-expression source of the project's ticket IDs, for the `history` penalty. */
  ticketIdPattern?: string;
  /** The command that prints the procedure to rewrite the documents. `--report` names it. */
  rewriteProcedureCommand?: string;
}

export function main(options?: MainOptions): number {
  const argv = options?.argv ?? process.argv;
  const stdout = options?.stdout ?? process.stdout;
  const stderr = options?.stderr ?? process.stderr;
  const cwd = options?.cwd ?? process.cwd();
  const evidence = options?.evidence ?? { ...readLaunchEvidence(), cwd };

  const args = parseArgs(argv);
  const { paths, unknownFlags, recursive, root, check, report, help, guide, search, version } =
    args;
  const baseDir = root ? resolve(cwd, root) : resolve(cwd, "docs");
  // cwd-relative form of baseDir, prepended to every displayed path so output is copy-pasteable.
  // A `--root` outside cwd yields a `..`-leading prefix; paths still strip and resolve correctly.
  const prefix = relative(cwd, baseDir);

  for (const flag of unknownFlags) stderr.write(`Unknown option: ${flag} (ignored)\n`);

  // Fold an explicit `--root` into every suggested command so each one is copy-pasteable against the
  // same custom root; `showRootOption` then drops the now-redundant `--root <path>` help row.
  const pm = commandsWithRoot(options?.commands ?? detectPackageManager(evidence), root);
  const showRootOption = root === undefined;

  // Mode precedence (each prints only its own output, then returns): version → help → guide →
  // search → report → check → listing/read.
  if (version) {
    stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }
  if (help) {
    stdout.write(renderHelp(pm, { full: true, showRootOption }));
    return 0;
  }
  if (guide) {
    stdout.write(renderGuide(pm));
    return 0;
  }
  if (search !== undefined) {
    const terms = search.split(/\s+/).filter((term) => term.length > 0);
    const lines = searchDocs(baseDir, terms, prefix);
    stdout.write(
      lines.length > 0 ? `${lines.join("\n")}\n` : `No documents match: ${terms.join(" ")}\n`,
    );
    return 0;
  }
  if (report || check) {
    const request = resolveCheckRequest({
      args,
      baseDir,
      prefix,
      cwd,
      scoreThreshold: options?.scoreThreshold,
      recordDirs: options?.recordDirs,
      ticketIdPattern: options?.ticketIdPattern,
      rewriteProcedureCommand: options?.rewriteProcedureCommand,
    });
    if ("usageError" in request) {
      stderr.write(`${request.usageError}\n`);
      return USAGE_ERROR_CODE;
    }
    const outcome = report ? { lines: reportDocs(request), failed: false } : checkDocs(request);
    for (const line of outcome.lines) stdout.write(`${line}\n`);
    return outcome.failed ? 1 : 0;
  }

  // A bare invocation always prefixes the listing with short help, so the command vocabulary
  // stays discoverable no matter how large the tree is. The set size governs only the listing
  // shape: a small set lists recursively, a large one keeps the top-level listing to avoid
  // dumping the whole tree. The threshold check walks the tree (capped at SMALL_SET_THRESHOLD),
  // and renderListing below walks it again to format — an intentional double traversal,
  // negligible at this threshold and not worth threading a shared pass through.
  const bare = paths.length === 0 && !recursive;
  if (bare)
    stdout.write(
      `${renderHelp(pm, {
        full: false,
        showRootOption,
        showRootCommand: options?.showRootCommandInShortHelp,
      })}\n`,
    );
  const smallSet = bare && countFilesUpTo(baseDir, SMALL_SET_THRESHOLD) < SMALL_SET_THRESHOLD;

  const { dirs, files } = classifyTargets(baseDir, paths, prefix);

  const listing = renderListing(baseDir, dirs, recursive || smallSet, paths.length === 0, prefix);
  if (listing) stdout.write(listing);

  const reads = renderReads(baseDir, files, prefix);
  if (reads) {
    if (listing) stdout.write("\n");
    stdout.write(reads);
  }

  return 0;
}

function readPackageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as {
    version?: string;
  };
  if (!pkg.version) throw new Error("docmap: package.json is missing 'version'");
  return pkg.version;
}

export interface ParsedArgs {
  paths: string[];
  unknownFlags: string[];
  /** The value flags of `--check` and `--report` given without a value. */
  missingValues: string[];
  recursive: boolean;
  root: string | undefined;
  check: boolean;
  report: boolean;
  base: string | undefined;
  threshold: string | undefined;
  recordDirs: string[];
  skipLinkCheck: boolean;
  help: boolean;
  guide: boolean;
  search: string | undefined;
  version: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const paths: string[] = [];
  const unknownFlags: string[] = [];
  const missingValues: string[] = [];
  let recursive = false;
  let root: string | undefined;
  let check = false;
  let report = false;
  let base: string | undefined;
  let threshold: string | undefined;
  const recordDirs: string[] = [];
  let skipLinkCheck = false;
  let help = false;
  let guide = false;
  let search: string | undefined;
  let version = false;

  for (let i = 0; i < args.length; ++i) {
    const arg = args[i];
    if (arg === "--root" && i + 1 < args.length) {
      root = args[++i];
    } else if (arg === "--search" && i + 1 < args.length) {
      search = args[++i];
    } else if (arg === "--base" || arg === "--threshold" || arg === "--record-dir") {
      // An option-shaped value is a missing value: an empty variable, or the next flag.
      const value = args[i + 1];
      if (value === undefined || value.startsWith("-")) missingValues.push(arg);
      else if (arg === "--base") base = args[++i];
      else if (arg === "--threshold") threshold = args[++i];
      else recordDirs.push(args[++i]);
    } else if (arg === "--recursive") {
      recursive = true;
    } else if (arg === "--check") {
      check = true;
    } else if (arg === "--report") {
      report = true;
    } else if (arg === "--skip-link-check") {
      skipLinkCheck = true;
    } else if (arg === "--help") {
      help = true;
    } else if (arg === "--guide") {
      guide = true;
    } else if (arg === "--version" || arg === "-v") {
      version = true;
    } else if (arg.startsWith("--")) {
      unknownFlags.push(arg);
    } else {
      paths.push(arg);
    }
  }

  return {
    paths,
    unknownFlags,
    missingValues,
    recursive,
    root,
    check,
    report,
    base,
    threshold,
    recordDirs,
    skipLinkCheck,
    help,
    guide,
    search,
    version,
  };
}

interface CheckInput {
  args: ParsedArgs;
  baseDir: string;
  prefix: string;
  cwd: string;
  scoreThreshold: number | undefined;
  recordDirs: string[] | undefined;
  ticketIdPattern: string | undefined;
  rewriteProcedureCommand: string | undefined;
}

interface UsageError {
  usageError: string;
}

function resolveCheckRequest(input: CheckInput): CheckRequest | UsageError {
  const { args, prefix, cwd } = input;
  if (args.missingValues.length > 0) {
    return { usageError: `${args.missingValues[0]} takes a value.` };
  }
  const threshold = resolveThreshold(args.threshold, input.scoreThreshold);
  if (threshold === undefined) {
    return { usageError: `--threshold takes a non-negative integer, not '${args.threshold}'.` };
  }
  const recordDirs = resolveRecordDirs(args.recordDirs, input.recordDirs);
  if (!Array.isArray(recordDirs)) return recordDirs;
  const targets: string[] = [];
  for (const path of args.paths) {
    const resolved = resolve(input.baseDir, normalizeTarget(path, prefix));
    if (!isUnder(input.baseDir, resolved) || !existsSync(resolved)) {
      return { usageError: `No file or directory at ${path} under the docs root.` };
    }
    targets.push(relative(input.baseDir, resolved).split(sep).join("/"));
  }
  const baseDir = existsSync(input.baseDir) ? realpathSync(input.baseDir) : input.baseDir;
  const request: CheckRequest = {
    baseDir,
    prefix,
    targets: targets.length > 0 ? targets : [""],
    referenceRoot: findReferenceRoot(cwd),
    threshold,
    recordDirs,
    ticketIdPattern: input.ticketIdPattern,
    skipLinkCheck: args.skipLinkCheck,
    rewriteProcedureCommand: input.rewriteProcedureCommand,
  };
  // `--report` takes no base.
  if (args.base === undefined || args.report) return request;
  if (!request.referenceRoot.isGitTopLevel) {
    return { usageError: "--base needs a Git repository in the working directory." };
  }
  if (!isUnder(request.referenceRoot.path, baseDir)) {
    return { usageError: "--base needs the docs root inside the Git repository." };
  }
  const baseCommit = findMergeBase(request.referenceRoot.path, args.base);
  if (baseCommit === undefined) {
    return { usageError: `Cannot find the merge base of ${args.base} and HEAD.` };
  }
  return { ...request, baseCommit };
}

function resolveThreshold(
  flag: string | undefined,
  option: number | undefined,
): number | undefined {
  if (flag === undefined) return option ?? DEFAULT_SCORE_THRESHOLD;
  return /^\d+$/.test(flag) ? Number(flag) : undefined;
}

function resolveRecordDirs(flags: string[], option: string[] | undefined): string[] | UsageError {
  const recordDirs: string[] = [];
  for (const dir of flags.length > 0 ? flags : (option ?? DEFAULT_RECORD_DIRS)) {
    const normalized = normalize(dir).split(sep).join("/").replace(/\/$/, "");
    if (isAbsolute(dir) || normalized === "." || /^\.\.(\/|$)/.test(normalized)) {
      return { usageError: `A record directory is a path below the docs root, not '${dir}'.` };
    }
    recordDirs.push(normalized);
  }
  return recordDirs;
}

interface HelpOptions {
  full: boolean;
  showRootOption: boolean;
  showRootCommand?: boolean;
}

export interface PackageManagerCommands {
  base: string;
  withArgs: string;
}

interface CommandRow {
  command: string;
  comment: string;
}

// Pad every command to the longest one so the `#` comments line up, whatever the
// package-manager prefix length (npm's `run … --` vs a bare `pnpm docmap`). This
// is why the command lists for short help, full help, and the guide all render
// through one helper instead of carrying hand-counted padding.
function renderCommands(rows: CommandRow[]): string {
  const width = Math.max(...rows.map((row) => row.command.length));
  return rows.map((row) => `${row.command.padEnd(width)} # ${row.comment}`).join("\n");
}

// Everyday browse/search commands, shared by short help, full help, and the guide.
// Examples carry the `docs/` prefix to nudge agents toward valid, openable paths.
function browseCommands(pm: PackageManagerCommands, showRootCommand = true): CommandRow[] {
  return [
    ...(showRootCommand ? [{ command: pm.base, comment: "list root documents" }] : []),
    { command: `${pm.withArgs} dir-a`, comment: "list a sub-directory" },
    { command: `${pm.withArgs} docs/dir-a/doc-1.md`, comment: "read a document" },
    {
      command: `${pm.withArgs} docs/dir-a/doc-1.md docs/doc-2.md dir-b`,
      comment: "several at once",
    },
    { command: `${pm.withArgs} --recursive`, comment: "list every document" },
    {
      command: `${pm.withArgs} --search "term1 term2"`,
      comment: "search documents (prefer browsing the documentation map)",
    },
  ];
}

// The `--root <path>` row documents the option only when no root is active; once a real root is
// folded into `pm` (see `commandsWithRoot`), every command already carries it, so the row is dropped
// to avoid a doubled `--root`.
function moreCommands(pm: PackageManagerCommands, showRootOption: boolean): CommandRow[] {
  const rows: CommandRow[] = [
    ...checkCommands(pm),
    {
      command: `${pm.withArgs} --check --skip-link-check`,
      comment: "validate names and frontmatter, not the links",
    },
    {
      command: `${pm.withArgs} --threshold <n>`,
      comment: `set the score threshold of --report and --check --base (default: ${DEFAULT_SCORE_THRESHOLD})`,
    },
    {
      command: `${pm.withArgs} --record-dir <dir>`,
      comment: `name a directory of records, which have no score; repeatable (default: ${DEFAULT_RECORD_DIRS.join(", ")})`,
    },
  ];
  if (showRootOption)
    rows.push({ command: `${pm.withArgs} --root <path>`, comment: "use a custom docs root" });
  rows.push({
    command: `${pm.withArgs} -v`,
    comment: "print the docmap version (alias: --version)",
  });
  return rows;
}

// The guide shows the browse/search set plus validation.
function guideCommands(pm: PackageManagerCommands): CommandRow[] {
  return [...browseCommands(pm), ...checkCommands(pm)];
}

function checkCommands(pm: PackageManagerCommands): CommandRow[] {
  return [
    { command: `${pm.withArgs} --check`, comment: "validate names, frontmatter and links" },
    {
      command: `${pm.withArgs} --check --base <ref>`,
      comment: "also fail on a document that got worse than at the merge base",
    },
    { command: `${pm.withArgs} --report`, comment: "score the documents" },
  ];
}

function renderHelp(
  pm: PackageManagerCommands,
  { full, showRootOption, showRootCommand = true }: HelpOptions,
): string {
  const lines = [
    "docmap — browse and read a project's docs/ tree of Markdown files.",
    "",
    "Commands:",
    "",
    "```bash",
    renderCommands(browseCommands(pm, showRootCommand)),
    "```",
    "",
    `Before planning or making a documentation change, run \`${pm.withArgs} --guide\` and follow its rules.`,
  ];
  if (full) {
    lines.push(
      "",
      "More:",
      "```bash",
      renderCommands(moreCommands(pm, showRootOption)),
      "```",
      "",
      "Positional paths are classified by the filesystem: a directory is listed, a file is read,",
      "an unmatched name falls back to a fuzzy basename search. The docs/ prefix is optional on input.",
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderGuide(pm: PackageManagerCommands): string {
  const template = readFileSync(new URL("../templates/guide.md", import.meta.url), "utf-8");
  // Callbacks insert each command verbatim: a replacement string would expand a `$&` in it.
  return template
    .replaceAll("{{COMMANDS}}", () => renderCommands(guideCommands(pm)))
    .replaceAll("{{PM_ARGS}}", () => pm.withArgs)
    .replaceAll("{{PM}}", () => pm.base);
}

interface ClassifiedTargets {
  dirs: string[];
  files: FileTarget[];
}

interface FileTarget {
  original: string;
  normalized: string;
}

function classifyTargets(baseDir: string, paths: string[], prefix: string): ClassifiedTargets {
  const dirs: string[] = [];
  const files: FileTarget[] = [];
  for (const original of paths) {
    const normalized = normalizeTarget(original, prefix);
    const resolved = resolve(baseDir, normalized);
    // Only list a target as a directory when it stays under baseDir. Traversal (`..`) or absolute
    // paths fall through to files, where readDocFile rejects them with the "⚠ Not found" message.
    if (isUnder(baseDir, resolved) && isDirectory(resolved)) dirs.push(normalized);
    else files.push({ original, normalized });
  }
  return { dirs, files };
}

function normalizeTarget(arg: string, prefix: string): string {
  const trimmed = arg.replace(/\/+$/, "");
  if (prefix.length > 0 && (trimmed === prefix || trimmed.startsWith(`${prefix}/`)))
    return trimmed.slice(prefix.length).replace(/^\/+/, "");
  return trimmed;
}

function renderListing(
  baseDir: string,
  dirs: string[],
  recursive: boolean,
  noPositionals: boolean,
  prefix: string,
): string {
  const targets = listingTargets(baseDir, dirs, recursive, noPositionals);
  if (targets.length === 0) return "";

  const allLines: string[] = [];
  for (const target of targets) allLines.push(...renderListingTarget(target, recursive, prefix));
  return allLines.join("\n");
}

// The root target can point at a folder that does not exist (no `docs/`, or a `--root` never
// created); any target can exist yet hold no documents. Each gets an explicit line so the output
// never degrades to a bare title with nothing under it.
function renderListingTarget(target: ListingTarget, recursive: boolean, prefix: string): string[] {
  const { targetDir, rootTitle, rootRelDir } = target;
  if (!existsSync(targetDir)) return [missingFolderMessage(prefix), ""];

  const formatted: FormatResult = recursive
    ? formatRecursive(targetDir, rootTitle, 1, rootRelDir, prefix)
    : formatDirectory(targetDir, rootTitle, listDirectory(targetDir), rootRelDir, prefix);
  if (formatted.hasFiles || formatted.hasSubdirList) return formatted.lines;
  return [...formatted.lines, EMPTY_LISTING_NOTE, ""];
}

function missingFolderMessage(prefix: string): string {
  const where = prefix.length > 0 ? `\`${prefix}/\`` : "the documentation root";
  return `No documentation folder at ${where}.`;
}

interface ListingTarget {
  targetDir: string;
  rootTitle: string;
  rootRelDir: string;
}

function listingTargets(
  baseDir: string,
  dirs: string[],
  recursive: boolean,
  noPositionals: boolean,
): ListingTarget[] {
  if (dirs.length > 0)
    return dirs.map((dir) => ({
      targetDir: resolve(baseDir, dir),
      rootTitle: dir ? `${dir}/` : "Documentation",
      rootRelDir: dir,
    }));
  if (noPositionals || recursive)
    return [{ targetDir: baseDir, rootTitle: "Documentation", rootRelDir: "" }];
  return [];
}

function renderReads(baseDir: string, files: FileTarget[], prefix: string): string {
  if (files.length === 0) return "";
  let cachedFiles: string[] | undefined;
  const getAllFiles = (): string[] => (cachedFiles ??= collectAllFiles(baseDir, ""));
  const blocks = files.map(({ original, normalized }) => {
    const result = readDocFile(baseDir, normalized, prefix, getAllFiles);
    if (!result) return `⚠ Not found: ${original}`;
    return `<document_file path="${result.path}">\n${result.content.trimEnd()}\n</document_file>`;
  });
  return `${blocks.join("\n\n")}\n`;
}

// Fold an explicit `--root <value>` into the command prefix so every suggested command targets the
// same custom root. Adding an argument means npm needs its `--` separator, so both forms derive from
// `withArgs` (which already carries it), not from the argument-less `base`.
function commandsWithRoot(
  pm: PackageManagerCommands,
  root: string | undefined,
): PackageManagerCommands {
  if (root === undefined) return pm;
  const rooted = `${pm.withArgs} --root ${shellQuoteArg(root)}`;
  return { base: rooted, withArgs: rooted };
}

// Quote a root that carries spaces or shell metacharacters so the suggested command stays
// copy-pasteable; a clean path is left bare.
function shellQuoteArg(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function detectPackageManager(evidence: LaunchEvidence): PackageManagerCommands {
  return invocationCommand(
    resolveInvocation({ packageName: "@alignfirst/docmap", binaryName: "docmap" }, evidence),
  );
}
