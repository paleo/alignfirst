import { lstatSync, mkdirSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { dirname } from "node:path";

import type { AlignfirstHome } from "./alignfirst-home.js";
import { writeFileAtomically } from "./atomic-write.js";
import { CliError } from "./cli-error.js";
import { errorMessage } from "./errors.js";
import { isPlainObject } from "./json-shape.js";
import { settingsFilePath } from "./settings.js";

const PRIVATE_MODE = 0o600;

/**
 * Rewrites root keys of `settings.json`. The other keys keep their value and order;
 * an absent file starts empty. `mutate` returns whether it changed the document: an unchanged
 * document is not written. The file keeps its mode, a new one is private, and a symlink stays: its
 * target receives the content.
 */
export function updateSettingsFile(
  alignfirstHome: AlignfirstHome,
  mutate: (settings: Record<string, unknown>) => boolean,
): void {
  const target = settingsTarget(settingsFilePath(alignfirstHome));
  const settings = target.stats === undefined ? {} : readSettingsObject(target.path);
  if (!mutate(settings)) return;
  mkdirSync(dirname(target.path), { recursive: true });
  writeFileAtomically(
    target.path,
    `${JSON.stringify(settings, undefined, 2)}\n`,
    target.stats === undefined ? PRIVATE_MODE : target.stats.mode & 0o7777,
  );
}

/** The file to write: the settings file, or the target of its symlink. */
function settingsTarget(path: string): { path: string; stats?: Stats } {
  if (!isPresent(path)) return { path };
  let real: string;
  try {
    real = realpathSync(path);
  } catch (error) {
    throw new CliError(`Error: cannot update ${path}: ${errorMessage(error)}`);
  }
  return { path: real, stats: statSync(real) };
}

function isPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function readSettingsObject(path: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new CliError(`Error: cannot update ${path}: ${errorMessage(error)}`);
  }
  if (isPlainObject(value)) return value;
  throw new CliError(`Error: cannot update ${path}: it must contain a JSON object.`);
}
