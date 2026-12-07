import { readConfigFile } from "@alignfirst/workspace/config";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "./cli-error.js";
import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import type { InspectionLine } from "./inspection.js";
import { isPlainObject, matching, object, optional, parseShape } from "./json-shape.js";
import { configSelectionOf } from "./project-layout.js";
import { warnUnknownSetting } from "./settings-warning.js";

export const CLI_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

const globalSettingsShape = object<GlobalSettings>(
  { cliVersion: optional(matching(CLI_VERSION_PATTERN)) },
  warnUnknownGlobalSetting,
);

interface CliPin {
  version: string;
  /** Absolute path of the file that holds the pin. */
  file: string;
}

interface CliPins {
  project?: CliPin;
  global?: CliPin;
}

interface GlobalSettings {
  cliVersion?: string;
}

/** Fails when the effective pin requires another version than the running one. */
export function assertPinnedVersion(ctx: CommandContext): void {
  // The global file is read only when needed: a broken one does not block a project pin.
  const pin = readProjectPin(ctx) ?? readGlobalPin(ctx.home);
  if (pin === undefined || pin.version === ctx.version) return;
  throw new CliError(
    `Error: alignfirst ${ctx.version} is running, but ${pin.file} pins cliVersion ${pin.version}. See \`${ctx.form} setup guide pin\`.`,
  );
}

/** The running version and the pins, as shown by `doctor` and the setup report. */
export function inspectCliPins(ctx: CommandContext): InspectionLine[] {
  const pins = readCliPins(ctx);
  const lines: InspectionLine[] = [{ level: "ok", text: `running ${ctx.version}` }];
  if (pins.project !== undefined) {
    lines.push(describeEffectivePin(ctx, "project", pins.project));
    if (pins.global !== undefined)
      lines.push({
        level: "ok",
        text: `global pin ${pins.global.version} in ${pins.global.file}, overridden by the project pin`,
      });
  } else if (pins.global !== undefined) {
    lines.push(describeEffectivePin(ctx, "global", pins.global));
  } else {
    lines.push({ level: "ok", text: "no pin" });
  }
  return lines;
}

function describeEffectivePin(
  ctx: CommandContext,
  scope: "project" | "global",
  pin: CliPin,
): InspectionLine {
  const prefix = `${scope} pin ${pin.version} in ${pin.file}`;
  if (pin.version === ctx.version) return { level: "ok", text: `${prefix}, matches` };
  return { level: "error", text: `${prefix}, differs from the running version` };
}

function readCliPins(ctx: CommandContext): CliPins {
  return { project: readProjectPin(ctx), global: readGlobalPin(ctx.home) };
}

/**
 * Read raw, before validation. A selection or parse failure holds no pin: the command reports it
 * later.
 */
function readProjectPin(ctx: CommandContext): CliPin | undefined {
  let value: unknown;
  let file: string;
  try {
    const location = configSelectionOf(ctx).alignfirst;
    if (!location.exists) return;
    file = location.path;
    value = readConfigFile(file);
  } catch {
    return;
  }
  if (!isPlainObject(value) || value.cliVersion === undefined) return;
  const version = value.cliVersion;
  if (typeof version !== "string" || !CLI_VERSION_PATTERN.test(version))
    throw new CliError(
      `Invalid ${file}: cliVersion must be an exact version, such as 1.2.3. Check the configuration.`,
    );
  return { version, file };
}

function readGlobalPin(home: string): CliPin | undefined {
  const file = globalSettingsPath(home);
  if (!existsSync(file)) return;
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    throw invalidGlobalSettings(file, errorMessage(error));
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalidGlobalSettings(file, "must contain valid JSON");
  }
  const settings = parseShape(globalSettingsShape, value, (detail) =>
    invalidGlobalSettings(file, detail),
  );
  return settings.cliVersion === undefined ? undefined : { version: settings.cliVersion, file };
}

function globalSettingsPath(home: string): string {
  return join(home, ".alignfirst", "settings.json");
}

function invalidGlobalSettings(file: string, detail: string): CliError {
  return new CliError(`Invalid ${file}: ${detail}`);
}

function warnUnknownGlobalSetting(path: string, key: string): void {
  warnUnknownSetting("alignfirst global", path, key);
}
