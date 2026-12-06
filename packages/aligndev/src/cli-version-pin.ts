import { readFileSync } from "node:fs";

import { isPlainObject } from "./json-shape.js";
import { readPackageVersion } from "./package-version.js";

export const CLI_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

/**
 * Reads the raw settings, before validation. An absent or unreadable file holds no pin:
 * `loadConfig` reports its errors. `alignfirst` is the caller's alignfirst command form, cited by
 * the error.
 */
export function assertPinnedVersion(settingsPath: string, alignfirst: string): void {
  const pin = readPin(settingsPath);
  if (pin === undefined) return;
  const version = readPackageVersion();
  if (pin === version) return;
  throw new Error(
    `Error: aligndev ${version} is running, but ${settingsPath} pins cliVersion ${pin}. See \`${alignfirst} setup guide pin\`.`,
  );
}

function readPin(settingsPath: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(settingsPath, "utf8"));
  } catch {
    return;
  }
  if (!isPlainObject(value) || value.cliVersion === undefined) return;
  const pin = value.cliVersion;
  if (typeof pin !== "string" || !CLI_VERSION_PATTERN.test(pin))
    throw new Error(
      `Error: invalid aligndev config ${settingsPath}: cliVersion must be an exact version`,
    );
  return pin;
}
