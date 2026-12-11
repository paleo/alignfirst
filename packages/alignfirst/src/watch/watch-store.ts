import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomically } from "../atomic-write.js";
import { errorMessage, isNodeError } from "../errors.js";
import type { Snapshot } from "./events.js";

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RECORD_EXTENSION = ".json";
// The records hold command outputs: only their owner reads them.
const DIRECTORY_MODE = 0o700;
const RECORD_MODE = 0o600;

export interface WatchRecord {
  // Unique to the creation: a watch removed, then added again under its name, gets another.
  id: string;
  owner: string;
  name: string;
  source: WatchSource;
  // Where `watch add` ran: the platform CLI runs from it.
  dir: string;
  intervalMs: number;
  judge: string | null;
  snapshot: Snapshot;
  pending: WatchEvent[];
  // Consecutive failed polls.
  failures: number;
  createdAt: string;
  polledAt: string;
}

export type WatchSource = GitHubSource | GitLabSource | LinearSource | CommandSource;

export interface GitHubSource {
  kind: "github";
  target: WatchTarget;
  repo?: string;
}

export interface GitLabSource {
  kind: "gitlab";
  target: WatchTarget;
  repo?: string;
}

export interface LinearSource {
  kind: "linear";
  target: WatchTarget;
  // The Linearis executable.
  cli: string;
}

export interface CommandSource {
  kind: "command";
  run: string;
}

export type WatchTarget = ItemTarget | ListTarget;

export interface ItemTarget {
  type: "issue" | "pr" | "mr";
  // The number, IID or identifier.
  id: string;
}

export interface ListTarget {
  type: "issues";
  // Passed to the platform's list command.
  filters: string[];
}

export interface WatchEvent {
  watch: string;
  type: string;
  summary: string;
  at: string;
}

export function isWatchName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

// The records of the owner, by name.
export function listWatches(home: string, owner: string): WatchRecord[] {
  const directory = ownerDirectory(home, owner);
  return readNames(directory)
    .filter((name) => name.endsWith(RECORD_EXTENSION))
    .map((name) => readRecord(join(directory, name)))
    .filter((record) => record !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The owners that hold a watch.
export function listOwners(home: string): string[] {
  return readNames(join(home, ".alignfirst", "watches"))
    .map((name) => decodeURIComponent(name))
    .filter((owner) => listWatches(home, owner).length > 0)
    .sort();
}

// The owner key is percent-encoded, with a leading `.` too, so that no key leaves the directory.
export function ownerDirectory(home: string, owner: string): string {
  const encoded = encodeURIComponent(owner);
  const safe = encoded.startsWith(".") ? `%2E${encoded.slice(1)}` : encoded;
  return join(home, ".alignfirst", "watches", safe);
}

export function watchExists(home: string, owner: string, name: string): boolean {
  return existsSync(recordPath(home, owner, name));
}

export function createOwnerDirectory(home: string, owner: string): string {
  const directory = ownerDirectory(home, owner);
  mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
  return directory;
}

export function createWatch(home: string, record: WatchRecord): void {
  createOwnerDirectory(home, record.owner);
  writeRecord(home, record);
}

// Writes the record unless it was removed or replaced meanwhile. Returns whether it wrote.
export function updateWatch(home: string, record: WatchRecord): boolean {
  const path = recordPath(home, record.owner, record.name);
  if (readRecord(path)?.id !== record.id) return false;
  writeRecord(home, record);
  return true;
}

// Removes the owner's directory with its last record, unless a `watch next` holds its lock.
export function removeWatch(home: string, owner: string, name: string): void {
  rmSync(recordPath(home, owner, name), { force: true });
  try {
    rmdirSync(ownerDirectory(home, owner));
  } catch (error) {
    if (!isNodeError(error) || (error.code !== "ENOTEMPTY" && error.code !== "ENOENT")) throw error;
  }
}

function writeRecord(home: string, record: WatchRecord): void {
  const path = recordPath(home, record.owner, record.name);
  writeFileAtomically(path, `${JSON.stringify(record, undefined, 2)}\n`, RECORD_MODE);
}

function recordPath(home: string, owner: string, name: string): string {
  if (!isWatchName(name)) throw new Error(`Error: invalid watch name "${name}".`);
  return join(ownerDirectory(home, owner), `${name}${RECORD_EXTENSION}`);
}

function readNames(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
}

// A record removed meanwhile reads as absent.
function readRecord(path: string): WatchRecord | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw new Error(`Error: cannot read the watch ${path}: ${errorMessage(error)}`);
  }
}
