import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { WorkspaceError } from "./errors.js";
import { assertFileDestination } from "./file-destinations.js";
import {
  canonicalPath,
  git,
  headCommit,
  isInside,
  isProjectTrackedDirectory,
  pathExists,
  readRepository,
  type GitContext,
} from "./git.js";
import type { SharedDirectoryProtection, WorkspaceHost } from "./operation.js";
import {
  kernelOwnedPaths,
  LEGACY_RUNTIME_DIR,
  REGISTRY_SUBDIR,
  resolveWorkspaceStorage,
  type WorkspaceStorage,
} from "./storage.js";
import { assertDirectoryPath } from "./registry-ownership.js";
import type { WorktreeContext } from "./worktree.js";

const IMPLICIT_LOCAL_SHARE_WARNING =
  "Warning: The share of .local is implicit and ends with AlignFirst 1.0. List .local in workspace.sharedDirs to keep it.";

export interface Preparation {
  apply: () => Promise<void>;
}

interface Link {
  path: string;
  source: string;
}

export async function validateMainBaseline(
  ctx: WorktreeContext,
  host: WorkspaceHost,
  env: NodeJS.ProcessEnv,
  storage?: WorkspaceStorage,
): Promise<SharedDirectoryProtection> {
  await host.validateWorkFiles(ctx.mainWorktree);
  const protection = await host.sharedDirectoryProtection(ctx.mainWorktree);
  const source = { cwd: ctx.mainWorktree, env };
  if (protection.plans.in === "project") assertIgnored(source, ".plans");
  validateRuntimeStorage(source, storage);
  // compat(local-share): remove in v1
  const local = join(ctx.mainWorktree, ".local");
  if (
    pathExists(local) &&
    !targetTracks(source, preparationCommit(source), ".local") &&
    !statSync(local).isDirectory()
  )
    throw new WorkspaceError(`Source is not a usable directory: ${local}`);
  return protection;
}

function preparationCommit(source: GitContext): string | undefined {
  const head = headCommit(source);
  if (head === undefined && canonicalPath(source.cwd) !== readRepository(source).mainWorktree)
    throw new WorkspaceError(
      "HEAD has no commit. Only the main worktree can be prepared before its initial commit.",
    );
  return head;
}

export function assertReservedCommit(
  source: GitContext,
  commit: string | undefined,
  protection: SharedDirectoryProtection,
  includeIndex = false,
  storage?: WorkspaceStorage,
): void {
  for (const name of [
    ...ownedCheckoutNames(selectedStorage(source, storage)),
    ...(protection.plans.in === "project" ? [".plans"] : []),
  ]) {
    if (targetTracks(source, commit, name, includeIndex))
      throw new WorkspaceError(
        `Target commit${includeIndex ? " or index" : ""} tracks ${name}. Untrack and ignore it before workspace setup.`,
      );
  }
}

/** Resolves the selected storage, or the project placement when the kernel runs without a host. */
function selectedStorage(source: GitContext, storage?: WorkspaceStorage): WorkspaceStorage {
  return resolveWorkspaceStorage(
    storage ?? { in: "project", mainWorktree: readRepository(source).mainWorktree },
    source.cwd,
  );
}

function ownedCheckoutNames(storage: WorkspaceStorage): string[] {
  if (storage.in === "companion") return [];
  return kernelOwnedPaths(storage).map((path) => relative(storage.currentWorktree, path));
}

function targetTracks(
  source: GitContext,
  commit: string | undefined,
  path: string,
  includeIndex = true,
): boolean {
  return (
    (commit !== undefined &&
      git(source, "--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", commit, "--", path)
        .length > 0) ||
    (includeIndex && git(source, "--literal-pathspecs", "ls-files", "-z", "--", path).length > 0)
  );
}

export async function planPreparation(
  ctx: WorktreeContext,
  host: WorkspaceHost,
  env: NodeJS.ProcessEnv,
  sharedDirs: string[],
  filePaths: string[],
  diagnostic: (message: string) => void,
  registryDir?: string,
  storage?: WorkspaceStorage,
): Promise<Preparation> {
  const selection = storage ?? { in: "project" as const, mainWorktree: ctx.mainWorktree };
  const mainStorage = resolveWorkspaceStorage(selection, ctx.mainWorktree);
  const targetStorage = resolveWorkspaceStorage(selection, ctx.currentWorktree);
  const mainRegistry = registryDir ?? mainStorage.registryDir;
  const mainOwned = kernelOwnedPaths(mainStorage).map(canonicalPath);
  const protection = await host.sharedDirectoryProtection(ctx.mainWorktree);
  const source = { cwd: ctx.mainWorktree, env };
  const target = { cwd: ctx.currentWorktree, env };
  const mainCommit = preparationCommit(source);
  const targetCommit = ctx.isMainWorktree ? mainCommit : preparationCommit(target);
  assertReservedCommit(target, targetCommit, protection, true, storage);
  validateRuntimeStorage(target, storage);
  const repo = readRepository(source);
  const links: Link[] = [];
  const createSources: string[] = [];
  if (!ctx.isMainWorktree && protection.plans.in === "project")
    links.push({ path: join(ctx.currentWorktree, ".plans"), source: protection.plans.path });
  // compat(local-share): remove in v1
  const sharesLocalImplicitly = !sharedDirs.some(
    (name) => resolve(ctx.mainWorktree, name) === join(ctx.mainWorktree, ".local"),
  );
  const names = new Set(sharedDirs);
  if (sharesLocalImplicitly) names.add(".local");
  for (const name of names) {
    const implicit = sharesLocalImplicitly && name === ".local";
    const main = resolve(ctx.mainWorktree, name);
    if (
      !implicit &&
      (name === "" ||
        !isInside(ctx.mainWorktree, main) ||
        main === ctx.mainWorktree ||
        [join(ctx.mainWorktree, ".plans"), ...mainOwned, protection.plans.path, mainRegistry].some(
          (reserved) =>
            isInside(canonicalPath(reserved), canonicalPath(main)) ||
            isInside(canonicalPath(main), canonicalPath(reserved)),
        ))
    )
      throw new WorkspaceError(
        `Shared directory overlaps mandatory plans/runtime storage: ${name}`,
      );
    if (targetTracks(target, targetCommit, name)) {
      if (!implicit) throw new WorkspaceError(`Shared directory is tracked: ${name}`);
      diagnostic(
        "Warning: Target branch tracks .local; it remains branch-local and is not shared.",
      );
      continue;
    }
    if (targetTracks(source, mainCommit, name)) {
      if (!implicit)
        throw new WorkspaceError(`Shared source contains project-tracked content: ${main}`);
      diagnostic("Warning: Main .local contains tracked content; it is not shared.");
      continue;
    }
    if (!pathExists(main)) {
      if (implicit) continue;
      createSources.push(main);
      if (!ctx.isMainWorktree)
        links.push({ path: resolve(ctx.currentWorktree, name), source: main });
      continue;
    }
    if (
      mainOwned.some(
        (owned) => isInside(owned, canonicalPath(main)) || isInside(canonicalPath(main), owned),
      )
    )
      throw new WorkspaceError(`Shared directory overlaps runtime storage: ${main}`);
    if (isProjectTrackedDirectory(source, main, repo.commonDir)) {
      if (!implicit)
        throw new WorkspaceError(`Shared source contains project-tracked content: ${main}`);
      diagnostic("Warning: Main .local contains tracked content; it is not shared.");
      continue;
    }
    if (!statSync(main).isDirectory())
      throw new WorkspaceError(`Source is not a usable directory: ${main}`);
    if (ctx.isMainWorktree) continue;
    if (implicit) diagnostic(IMPLICIT_LOCAL_SHARE_WARNING);
    links.push({ path: resolve(ctx.currentWorktree, name), source: main });
  }
  if (
    pathExists(mainRegistry) &&
    (lstatSync(mainRegistry).isSymbolicLink() || !statSync(mainRegistry).isDirectory())
  )
    throw new WorkspaceError(`Conflicting main registry destination: ${mainRegistry}`);
  const registryLink =
    !ctx.isMainWorktree && targetStorage.in === "project"
      ? { path: join(targetStorage.runtimeDir, REGISTRY_SUBDIR), source: mainRegistry }
      : undefined;
  if (registryLink) links.push(registryLink);
  for (const [index, link] of links.entries()) {
    checkLink(link);
    for (const other of links.slice(index + 1)) {
      if (isInside(link.path, other.path) || isInside(other.path, link.path))
        throw new WorkspaceError(
          `Overlapping shared directory destinations: ${link.path}, ${other.path}`,
        );
    }
  }
  for (const path of filePaths) {
    const destination = assertFileDestination(ctx.currentWorktree, path, mainRegistry);
    if (
      kernelOwnedPaths(targetStorage).some((owned) => isInside(owned, destination)) ||
      links.some((link) => isInside(link.path, destination) || isInside(destination, link.path))
    )
      throw new WorkspaceError(`File destination overlaps shared or runtime storage: ${path}`);
  }
  return {
    apply: async () => {
      mkdirSync(targetStorage.runtimeDir, { recursive: true });
      mkdirSync(mainRegistry, { recursive: true });
      for (const source of createSources) mkdirSync(source, { recursive: true });
      for (const link of links) {
        checkLink(link);
        if (!pathExists(link.path)) {
          mkdirSync(dirname(link.path), { recursive: true });
          symlinkSync(link.source, link.path, "dir");
        }
      }
      const shared = links.filter((link) => link !== registryLink);
      ensureExclusions(
        source,
        shared.map((link) => relative(ctx.currentWorktree, link.path)),
      );
      for (const link of shared) assertIgnored(target, relative(ctx.currentWorktree, link.path));
      await host.validateWorkFiles(ctx.currentWorktree);
    },
  };
}

export function validateRuntimeStorage(source: GitContext, storage?: WorkspaceStorage): void {
  const selected = selectedStorage(source, storage);
  if (selected.in === "companion") {
    assertDirectoryPath(resolve(selected.registryDir, "../.."), selected.runtimeDir);
    assertDirectoryPath(resolve(selected.registryDir, "../.."), selected.registryDir);
  }
  const path = selected.runtimeDir;
  const tracked = ownedCheckoutNames(selected).find((name) =>
    targetTracks(source, preparationCommit(source), name),
  );
  if (tracked !== undefined)
    throw new WorkspaceError(
      `Runtime storage is tracked: ${join(selected.currentWorktree, tracked)}`,
    );
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
    throw new WorkspaceError(`Runtime storage must be a local directory: ${path}`);
  const logs = join(path, "logs");
  const logsStat = lstatSync(logs, { throwIfNoEntry: false });
  if (logsStat && (!logsStat.isDirectory() || logsStat.isSymbolicLink()))
    throw new WorkspaceError(`Runtime logs must be a local directory: ${logs}`);
  if (logsStat) {
    for (const name of readdirSync(logs)) {
      const file = join(logs, name);
      if (!lstatSync(file).isFile())
        throw new WorkspaceError(`Conflicting runtime log destination: ${file}`);
    }
  }
  if (selected.in === "project") assertRuntimeIgnored(source, selected);
}

// Directory-only ignore rules count before the directory exists; symlinks never do.
function assertRuntimeIgnored(source: GitContext, storage: WorkspaceStorage): void {
  if (storage.runtimeDirName === LEGACY_RUNTIME_DIR) {
    assertIgnored(
      source,
      `${LEGACY_RUNTIME_DIR}/`,
      () =>
        "This clone still uses the legacy .local-wt runtime: run `alignfirst setup guide upgrade-data-dir`.",
    );
    return;
  }
  const hint = () => legacyIgnoreRuleHint(source);
  assertIgnored(source, `${storage.runtimeDirName}/logs/`, hint);
  const registry = `${storage.runtimeDirName}/${REGISTRY_SUBDIR}`;
  assertIgnored(
    source,
    storage.currentWorktree === storage.mainWorktree ? `${registry}/` : registry,
    hint,
  );
}

function assertIgnored(source: GitContext, path: string, hint?: () => string | undefined): void {
  try {
    git(source, "check-ignore", "-q", "--", path);
  } catch {
    const suffix = hint?.();
    throw new WorkspaceError(
      `Path is not ignored: ${join(source.cwd, path)}. Add effective local Git exclusions or prepare shared/companion work files before retrying; tracked ignore rules were not edited.${suffix === undefined ? "" : ` ${suffix}`}`,
    );
  }
}

/** A fresh clone resolves to `.data`, while the project may still ignore only `.local-wt/`. */
function legacyIgnoreRuleHint(source: GitContext): string | undefined {
  try {
    git(source, "check-ignore", "-q", "--", `${LEGACY_RUNTIME_DIR}/`);
  } catch {
    return;
  }
  return "The ignore rules still target the legacy .local-wt runtime: run `alignfirst setup guide upgrade-data-dir`.";
}

function checkLink(link: Link): void {
  if (!pathExists(link.path)) return;
  try {
    if (
      lstatSync(link.path).isSymbolicLink() &&
      realpathSync(link.path) === canonicalPath(link.source)
    )
      return;
  } catch {
    /* Broken and cyclic links are conflicts. */
  }
  throw new WorkspaceError(
    `Conflicting shared directory destination: ${link.path}. Existing content was preserved.`,
  );
}

function ensureExclusions(source: GitContext, names: string[]): void {
  if (names.length === 0) return;
  const path = git(
    source,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "info/exclude",
  ).trim();
  let content = pathExists(path) ? readFileSync(path, "utf8") : "";
  for (const name of names) {
    const pattern = `/${name}`;
    if (content.split(/\r?\n/u).includes(pattern)) continue;
    mkdirSync(dirname(path), { recursive: true });
    const addition = `${content === "" || content.endsWith("\n") ? "" : "\n"}${pattern}\n`;
    appendFileSync(path, addition);
    content += addition;
  }
}
