import { DAY_MS, listReleases, readLastUsed, removeReleaseTree, type Store } from "./store.js";

const RECENT_USE_MS = 30 * DAY_MS;

export interface PruneInput {
  releases: string[];
  defaultVersion: string;
  previousDefault?: string;
  /** The global pins of every AlignFirst home of the account. */
  pins: readonly string[];
  /** The `last-used` time of each release; a release without a marker has none. */
  lastUsed: ReadonlyMap<string, number>;
  now: number;
}

/** Every release except the default, the previous default, the global pins and the recent ones. */
export function releasesToPrune(input: PruneInput): string[] {
  const kept = new Set([input.defaultVersion, input.previousDefault, ...input.pins]);
  return input.releases.filter((version) => {
    if (kept.has(version)) return false;
    const used = input.lastUsed.get(version);
    return used === undefined || input.now - used >= RECENT_USE_MS;
  });
}

export interface PruneOptions {
  defaultVersion: string;
  previousDefault?: string;
  pins: readonly string[];
}

/** Removes the releases to prune. Requires the store lock. Returns the removed versions. */
export function pruneStore(store: Store, options: PruneOptions): string[] {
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
  for (const version of pruned) removeReleaseTree(store, version);
  return pruned;
}
