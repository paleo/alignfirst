import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { writeFileAtomically } from "./atomic-write.js";
import { CliError } from "./cli-error.js";
import { errorMessage } from "./errors.js";
import { isPlainObject } from "./json-shape.js";
import { settingsFilePath } from "./settings.js";

/**
 * Rewrites root keys of `~/.alignfirst/settings.json`. The other keys keep their value and order;
 * an absent file starts empty. `mutate` returns whether it changed the document: an unchanged
 * document is not written.
 */
export function updateSettingsFile(
  home: string,
  mutate: (settings: Record<string, unknown>) => boolean,
): void {
  const path = settingsFilePath(home);
  const settings = existsSync(path) ? readSettingsObject(path) : {};
  if (!mutate(settings)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomically(path, `${JSON.stringify(settings, undefined, 2)}\n`);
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
