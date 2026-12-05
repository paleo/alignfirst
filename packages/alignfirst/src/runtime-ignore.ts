import { LEGACY_RUNTIME_DIR, type WorkspaceStorage } from "@alignfirst/workspace";

/** The paths the kernel owns in a `.data` checkout. The rest of `.data` belongs to the project. */
export const KERNEL_DATA_PATHS = [".data/logs", ".data/workspace-registry"] as const;

/**
 * Ignore rules for a project-local runtime. The registry rule has no trailing slash: in a linked
 * worktree the registry is a symlink, which a directory-only rule never matches.
 */
export function runtimeIgnoreRules(storage: WorkspaceStorage): string[] {
  if (storage.runtimeDirName === LEGACY_RUNTIME_DIR) return [`${LEGACY_RUNTIME_DIR}/`];
  const [logs, registry] = KERNEL_DATA_PATHS;
  return [`${logs}/`, registry];
}
