import { readConfigFile } from "@alignfirst/workspace/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { CliError } from "./cli-error.js";
import type { CommandContext } from "./context.js";
import { errorMessage } from "./errors.js";
import type { InspectionLine } from "./inspection-line.js";
import {
  fallbackEntry,
  findBinaryOnPath,
  freePathEntry,
  isReusableEntry,
  leadsToLauncher,
  runsLauncher,
} from "./install/launcher.js";
import { pathSetupOf } from "./install/shell-profile.js";
import { readInstall, storeOf } from "./install/store.js";
import { isPlainObject } from "./json-shape.js";
import { configSelectionOf } from "./project-layout.js";
import { CLI_VERSION_PATTERN, settingsOf } from "./settings.js";

interface CliPin {
  version: string;
  /** Absolute path of the file that holds the pin. */
  file: string;
}

/** Fails when the effective pin requires another version than the running one. */
export function assertPinnedVersion(ctx: CommandContext): void {
  // The global file is read only without a project pin.
  const pin = readProjectPin(ctx) ?? readGlobalPin(ctx);
  if (pin === undefined || pin.version === ctx.version) return;
  throw new CliError(
    `Error: alignfirst ${ctx.version} is running, but ${pin.file} pins cliVersion ${pin.version}. ` +
      `Install the CLI to run pinned releases from its store: \`${ctx.runnerForm} install\`. ` +
      `See \`${ctx.form} setup guide pin\`.`,
  );
}

/** The project pin for the release resolution; an invalid pin counts as absent. */
export function peekProjectPin(ctx: CommandContext): string | undefined {
  try {
    return readProjectPin(ctx)?.version;
  } catch {
    return;
  }
}

/** The running version and the pins, as shown by `doctor` and the `setup status` report. */
export function inspectCliPins(ctx: CommandContext): InspectionLine[] {
  return [
    { level: "ok", text: `running ${ctx.version}` },
    ...inspectPins(ctx),
    ...inspectInstall(ctx),
  ];
}

/** An invalid project pin stands for the pins: it fails every other command. */
function inspectPins(ctx: CommandContext): InspectionLine[] {
  let project: CliPin | undefined;
  try {
    project = readProjectPin(ctx);
  } catch (error) {
    return [{ level: "error", text: errorMessage(error) }];
  }
  const global = readGlobalPin(ctx);
  if (project === undefined)
    return [
      global === undefined
        ? { level: "ok", text: "no pin" }
        : describeEffectivePin(ctx, "global", global),
    ];
  if (global === undefined) return [describeEffectivePin(ctx, "project", project)];
  return [
    describeEffectivePin(ctx, "project", project),
    {
      level: "ok",
      text: `global pin ${global.version} in ${global.file}, overridden by the project pin`,
    },
  ];
}

/** The install, its settings, its runtime, the launcher on `PATH` and the last background update. */
function inspectInstall(ctx: CommandContext): InspectionLine[] {
  const store = storeOf(ctx.home);
  const settings = settingsOf(ctx);
  const flags: InspectionLine = {
    level: "ok",
    text: `autoUpdate ${settings.autoUpdate === true}, preferInstalled ${settings.preferInstalled === true}`,
  };
  const install = readInstall(store);
  if (install === undefined) return [{ level: "ok", text: "install absent" }, flags];
  const { record, defaultVersion } = install;
  const lines: InspectionLine[] = [
    { level: "ok", text: `install ${defaultVersion} by default, launcher ${store.launcher}` },
    flags,
  ];
  if (!existsSync(record.runtime.path))
    lines.push({
      level: "error",
      text: `the recorded runtime ${record.runtime.path} is missing; repair: ${ctx.runnerForm} install`,
    });
  const pathLine = inspectLauncherOnPath(ctx, record.pathEntry ?? store.launcher, store.launcher);
  if (pathLine !== undefined) lines.push(pathLine);
  const failure = lastUpdateFailure(store.updateLog);
  if (failure !== undefined)
    lines.push({ level: "warn", text: `the last background update failed: ${failure}` });
  return lines;
}

/**
 * The skills call the bare `alignfirst`. A broken entry needs a new install, whatever comes first on
 * `PATH`; a working one, its directory on `PATH`.
 */
function inspectLauncherOnPath(
  ctx: CommandContext,
  entry: string,
  launcher: string,
): InspectionLine | undefined {
  const found = ctx.env.PATH === undefined ? undefined : findBinaryOnPath(ctx.env.PATH);
  if (found !== undefined && runsLauncher(found, launcher)) return;
  if (!leadsToLauncher(entry, launcher)) return describeBrokenEntry(ctx, entry, launcher);
  if (found !== undefined)
    return {
      level: "warn",
      text: `the alignfirst on PATH is ${found}, not the launcher ${launcher}`,
    };
  return describeMissingFromPath(ctx, entry);
}

/**
 * `install` repairs the entry, or takes another one. It fails when every candidate is taken: the
 * foreign file in the way comes first.
 */
function describeBrokenEntry(ctx: CommandContext, entry: string, launcher: string): InspectionLine {
  const blocked =
    !isReusableEntry(entry, launcher) && freePathEntry(ctx.home, ctx.env.PATH ?? "") === undefined;
  if (blocked)
    return {
      level: "error",
      text: `${fallbackEntry(ctx.home)} is not the launcher and leaves no free PATH entry; repair: remove it, then run ${ctx.runnerForm} install`,
    };
  return {
    level: "error",
    text: `${entry} does not run the launcher ${launcher}; repair: ${ctx.runnerForm} install`,
  };
}

function describeMissingFromPath(ctx: CommandContext, entry: string): InspectionLine {
  const { profile, line } = pathSetupOf(dirname(entry), ctx.home, ctx.env, process.platform);
  const text = `alignfirst is missing from PATH; repair: add \`${line}\` to ${profile}, then open a new shell`;
  // A macOS app started from the Dock gets a minimal PATH, without the shell profile.
  const dock =
    "; a harness started from the Dock may not read the profile: start it from a terminal";
  return { level: "error", text: process.platform === "darwin" ? text + dock : text };
}

/** The message of a failed update starts with the first line that starts with `Error:`. */
function lastUpdateFailure(log: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(log, "utf8");
  } catch {
    return;
  }
  return text.split("\n").find((line) => line.startsWith("Error:"));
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

/** An invalid machine pin is ignored, with the warning of the settings load. */
function readGlobalPin(ctx: CommandContext): CliPin | undefined {
  const { cliVersion, path } = settingsOf(ctx);
  return cliVersion === undefined ? undefined : { version: cliVersion, file: path };
}
