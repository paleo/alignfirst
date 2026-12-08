import { lstatSync } from "node:fs";
import { resolve } from "node:path";

import type { DevServerEntry } from "./dev-servers-registry.js";
import { WorkspaceError } from "./errors.js";
import { readRegistry, writeRegistry } from "./registry-storage.js";
import { readWorkspaces } from "./workspaces.js";

const FILENAME = "dev-server-state.json";
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["version", "runs"],
  properties: {
    version: { const: 1 },
    runs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["worktree", "startedAt"],
        properties: {
          worktree: { type: "string", pattern: "^/" },
          startedAt: { type: "string", format: "date-time" },
          instanceId: { type: "string", minLength: 1 },
          expiresAt: { type: "string", format: "date-time" },
          stopOwner: {
            type: "object",
            additionalProperties: false,
            required: ["pid", "token"],
            properties: {
              pid: { type: "integer", minimum: 1 },
              token: { type: "string", minLength: 1 },
            },
          },
        },
      },
    },
  },
};

export interface DevServerStates {
  runs: DevServerRunState[];
}

export interface DevServerRunState {
  worktree: string;
  startedAt: string;
  instanceId?: string;
  /** Deadline of a time-limited run, ISO 8601. Absent on an unlimited run. */
  expiresAt?: string;
  /** Exclusive stop claim held while cleanup runs outside the registry lock. */
  stopOwner?: StopOwner;
}

export interface StopOwner {
  pid: number;
  token: string;
}

export function readDevServerStates(mainWorktree: string, registryDir: string): DevServerStates {
  readWorkspaces(mainWorktree, registryDir);
  const path = devServerStateFilePath(mainWorktree, registryDir);
  const data = readRegistry<DevServerStates>(path, SCHEMA, { runs: [] }, mainWorktree);
  const paths = data.runs.map((run) => resolve(run.worktree));
  if (new Set(paths).size !== paths.length)
    throw new WorkspaceError(`Invalid registry ${path}: duplicate dev-server state identities.`);
  return { runs: data.runs.map((run) => ({ ...run, worktree: resolve(run.worktree) })) };
}

export function findDevServerRunState(
  mainWorktree: string,
  registryDir: string,
  entry: DevServerEntry,
): DevServerRunState | undefined {
  return readDevServerStates(mainWorktree, registryDir).runs.find((run) =>
    matchesRunEntry(run, entry),
  );
}

/** Skips creating the sidecar when absent and empty so unused registries stay unchanged. */
export function writeDevServerStates(
  mainWorktree: string,
  registryDir: string,
  data: DevServerStates,
): void {
  const path = devServerStateFilePath(mainWorktree, registryDir);
  if (data.runs.length === 0 && lstatSync(path, { throwIfNoEntry: false }) === undefined) return;
  writeRegistry(path, { version: 1, runs: data.runs }, SCHEMA, mainWorktree);
}

export function pruneDevServerStates(
  states: DevServerStates,
  servers: DevServerEntry[],
): DevServerStates {
  return {
    runs: states.runs.filter(
      (run) =>
        (run.expiresAt !== undefined || run.stopOwner !== undefined) &&
        servers.some((entry) => matchesRunEntry(run, entry)),
    ),
  };
}

export function matchesRunEntry(
  state: Pick<DevServerRunState, "worktree" | "startedAt" | "instanceId">,
  entry: Pick<DevServerEntry, "worktree" | "startedAt" | "instanceId">,
): boolean {
  return (
    resolve(state.worktree) === resolve(entry.worktree) &&
    state.startedAt === entry.startedAt &&
    state.instanceId === entry.instanceId
  );
}

export function devServerStateFilePath(mainWorktree: string, registryDir: string): string {
  return resolve(mainWorktree, registryDir, FILENAME);
}
