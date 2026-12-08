import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  DAY_MS,
  listReleases,
  readLastUsed,
  releaseDir,
  type Store,
  withStoreLock,
} from "./store.js";

const RECENT_USE_MS = 30 * DAY_MS;

export interface PruneInput {
  releases: string[];
  defaultVersion: string;
  previousDefault?: string;
  machinePin?: string;
  /** The `last-used` time of each release; a release without a marker has none. */
  lastUsed: ReadonlyMap<string, number>;
  now: number;
}

/** Every release except the default, the previous default, the machine pin and the recent ones. */
export function releasesToPrune(input: PruneInput): string[] {
  const kept = new Set([input.defaultVersion, input.previousDefault, input.machinePin]);
  return input.releases.filter((version) => {
    if (kept.has(version)) return false;
    const used = input.lastUsed.get(version);
    return used === undefined || input.now - used >= RECENT_USE_MS;
  });
}

export interface PruneOptions {
  defaultVersion: string;
  previousDefault?: string;
  machinePin?: string;
}

/** Removes the releases to prune, under the store lock. Returns the removed versions. */
export function pruneStore(store: Store, options: PruneOptions): Promise<string[]> {
  return withStoreLock(store, () => {
    const releases = listReleases(store);
    const pruned = releasesToPrune({
      ...options,
      releases,
      lastUsed: new Map(
        releases.flatMap((version) => {
          const used = readLastUsed(store, version);
          return used === undefined ? [] : [[version, used] as const];
        }),
      ),
      now: Date.now(),
    });
    for (const version of pruned) removeRelease(store, version);
    return pruned;
  });
}

/** The rename takes the release out of the store at once; the deletion may then take its time. */
function removeRelease(store: Store, version: string): void {
  mkdirSync(store.staging, { recursive: true });
  const removed = join(store.staging, `${version}.removed`);
  rmSync(removed, { recursive: true, force: true });
  renameSync(releaseDir(store, version), removed);
  rmSync(removed, { recursive: true, force: true });
}
