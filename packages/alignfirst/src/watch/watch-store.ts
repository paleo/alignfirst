import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { AlignfirstHome } from "../alignfirst-home.js";
import { createFileAtomically, writeFileAtomically } from "../atomic-write.js";
import { errorMessage, isNodeError } from "../errors.js";
import type { ProfileChoice } from "../settings.js";
import type { Snapshot } from "./events.js";

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// The owner directory and the lock's staging name, `<owner>.<uuid>.tmp`, fit the 255-byte limit of
// a file name.
export const MAX_ENCODED_OWNER_LENGTH = 200;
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
  // Present when `watch add` received `--judge-profile`: every poll judges with it.
  judgeChoice?: ProfileChoice;
  snapshot: Snapshot;
  pending: WatchEvent[];
  /** Polled no more: the record is removed once its pending events are delivered. */
  ended?: boolean;
  // Consecutive failed polls.
  failures: number;
  createdAt: string;
  polledAt: string;
}

export type WatchSource =
  GitHubSource | GitLabSource | LinearSource | CommandSource | MessageSource | DiscussionSource;

export interface GitHubSource {
  kind: "github";
  target: WatchTarget;
  repo?: string;
  // The gh executable, or a launcher that selects the account.
  cli: string;
}

export interface GitLabSource {
  kind: "gitlab";
  target: WatchTarget;
  repo?: string;
  // The glab executable, or a launcher that selects the account.
  cli: string;
}

export interface LinearSource {
  kind: "linear";
  target: WatchTarget;
  // The Linearis executable, or a launcher that selects the workspace.
  cli: string;
}

export interface CommandSource {
  kind: "command";
  run: string;
}

export interface MessageSource {
  kind: "message";
  id: number;
  /** Wait for an answer: a read alone reports nothing. */
  answer: boolean;
}

export interface DiscussionSource {
  kind: "discussion";
  id: number;
  /** Also report the owner's messages that the other side has read. */
  reads: boolean;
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

export function isOwnerKey(owner: string): boolean {
  return encodeOwner(owner).length <= MAX_ENCODED_OWNER_LENGTH;
}

// The records of the owner, by name.
export function listWatches(alignfirstHome: AlignfirstHome, owner: string): WatchRecord[] {
  const directory = ownerDirectory(alignfirstHome, owner);
  return readNames(directory)
    .filter((name) => name.endsWith(RECORD_EXTENSION))
    .map((name) => readRecord(join(directory, name)))
    .filter((record) => record !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The owners that hold a watch. No owner directory starts with a `.`.
export function listOwners(alignfirstHome: AlignfirstHome): string[] {
  return readNames(watchesDirectory(alignfirstHome))
    .filter((name) => !name.startsWith("."))
    .map((name) => decodeURIComponent(name))
    .filter((owner) => listWatches(alignfirstHome, owner).length > 0)
    .sort();
}

export function ownerDirectory(alignfirstHome: AlignfirstHome, owner: string): string {
  return join(watchesDirectory(alignfirstHome), encodeOwner(owner));
}

// The lock path of the owner's `watch next`, its parent created. It lies outside the owner
// directory, which holds only records, so the removal of the last record removes the directory.
export function prepareOwnerLock(alignfirstHome: AlignfirstHome, owner: string): string {
  const locks = join(watchesDirectory(alignfirstHome), ".locks");
  mkdirSync(locks, { recursive: true, mode: DIRECTORY_MODE });
  return join(locks, encodeOwner(owner));
}

function watchesDirectory(alignfirstHome: AlignfirstHome): string {
  return join(alignfirstHome.path, "watches");
}

// Percent-encoded, with a leading `.` too, so that no key leaves the directory or names `.locks`.
function encodeOwner(owner: string): string {
  const encoded = encodeURIComponent(owner);
  return encoded.startsWith(".") ? `%2E${encoded.slice(1)}` : encoded;
}

export function watchExists(alignfirstHome: AlignfirstHome, owner: string, name: string): boolean {
  return existsSync(recordPath(alignfirstHome, owner, name));
}

// Returns whether it created the record: the owner's watch that holds the name stays. A `watch
// remove` of the owner's last record may remove the directory between its creation and the write:
// the write then creates it again.
export function createWatch(alignfirstHome: AlignfirstHome, record: WatchRecord): boolean {
  try {
    return createRecord(alignfirstHome, record);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    return createRecord(alignfirstHome, record);
  }
}

function createRecord(alignfirstHome: AlignfirstHome, record: WatchRecord): boolean {
  mkdirSync(ownerDirectory(alignfirstHome, record.owner), {
    recursive: true,
    mode: DIRECTORY_MODE,
  });
  const path = recordPath(alignfirstHome, record.owner, record.name);
  try {
    createFileAtomically(path, serializeRecord(record), RECORD_MODE);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") return false;
    throw error;
  }
}

function serializeRecord(record: WatchRecord): string {
  return `${JSON.stringify(record, undefined, 2)}\n`;
}

// Writes the record unless it was removed or replaced meanwhile. Returns whether it wrote.
export function updateWatch(alignfirstHome: AlignfirstHome, record: WatchRecord): boolean {
  if (!isCurrent(alignfirstHome, record)) return false;
  writeRecord(alignfirstHome, record);
  return true;
}

/** Removes an ended watch, unless it was removed or replaced meanwhile. */
export function removeEndedWatch(alignfirstHome: AlignfirstHome, record: WatchRecord): void {
  if (isCurrent(alignfirstHome, record)) removeWatch(alignfirstHome, record.owner, record.name);
}

function isCurrent(alignfirstHome: AlignfirstHome, { id, owner, name }: WatchRecord): boolean {
  return readRecord(recordPath(alignfirstHome, owner, name))?.id === id;
}

// Removes the owner's directory with its last record.
export function removeWatch(alignfirstHome: AlignfirstHome, owner: string, name: string): void {
  rmSync(recordPath(alignfirstHome, owner, name), { force: true });
  try {
    rmdirSync(ownerDirectory(alignfirstHome, owner));
  } catch (error) {
    if (!isNodeError(error) || (error.code !== "ENOTEMPTY" && error.code !== "ENOENT")) throw error;
  }
}

function writeRecord(alignfirstHome: AlignfirstHome, record: WatchRecord): void {
  const path = recordPath(alignfirstHome, record.owner, record.name);
  writeFileAtomically(path, serializeRecord(record), RECORD_MODE);
}

function recordPath(alignfirstHome: AlignfirstHome, owner: string, name: string): string {
  if (!isWatchName(name)) throw new Error(`Error: invalid watch name "${name}".`);
  return join(ownerDirectory(alignfirstHome, owner), `${name}${RECORD_EXTENSION}`);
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
