import { LEGACY_RUNTIME_DIR, type WorkspaceStorage } from "@alignfirst/workspace";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";

export const UPGRADE_DATA_DIR_TOPIC = "upgrade-data-dir";

export interface LegacyRuntimeSignal {
  kind: "legacyMode" | "leftover";
  /** The `.local-wt` directory. */
  path: string;
}

/**
 * Legacy mode, or else each leftover `.local-wt` at the storage base or in the current worktree.
 */
export function detectLegacyRuntime(storage: WorkspaceStorage): LegacyRuntimeSignal[] {
  if (storage.runtimeDirName === LEGACY_RUNTIME_DIR)
    return [{ kind: "legacyMode", path: dirname(storage.registryDir) }];
  const base = storage.in === "companion" ? storage.companionDir : storage.mainWorktree;
  const candidates = new Set(
    [base, storage.currentWorktree]
      .filter((dir) => dir !== undefined)
      .map((dir) => join(dir, LEGACY_RUNTIME_DIR)),
  );
  return [...candidates]
    .filter((path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined)
    .map((path): LegacyRuntimeSignal => ({ kind: "leftover", path }));
}

export function describeLegacyRuntime({ kind, path }: LegacyRuntimeSignal): string {
  return kind === "legacyMode"
    ? `legacy ${LEGACY_RUNTIME_DIR} runtime directory in use (${path})`
    : `leftover ${LEGACY_RUNTIME_DIR} directory (${path})`;
}

export function legacyRuntimeWarning(form: string): string {
  return `Warning: this clone uses the legacy ${LEGACY_RUNTIME_DIR} runtime directory. Upgrade guide: ${upgradeDataDirCommand(form)}`;
}

export function upgradeDataDirCommand(form: string): string {
  return `${form} setup guide ${UPGRADE_DATA_DIR_TOPIC}`;
}
