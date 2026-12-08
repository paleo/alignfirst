import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { addRelease, addReleaseUnderLock } from "../install/add-release.js";
import {
  isReusableEntry,
  linkLauncher,
  type PathEntry,
  recordedPathEntry,
  resolvesTo,
  selectPathEntry,
  writeLauncher,
} from "../install/launcher.js";
import { runningRuntime } from "../install/package-manager.js";
import {
  hasRelease,
  readDefaultVersion,
  readInstallRecord,
  requireInstall,
  type RuntimeRecord,
  type Store,
  storeOf,
  withStoreLock,
  writeDefaultVersion,
  writeInstallRecord,
} from "../install/store.js";
import { compareVersions } from "../install/version-order.js";
import { parseCommandArgs } from "../parse-args.js";
import { CLI_VERSION_PATTERN } from "../settings.js";
import { updateSettingsFile } from "../settings-write.js";
import { renderSkillsInstall } from "../setup/topics.js";
import { callerInvocation, skillsCommand } from "../skills.js";

const ENABLED_SETTINGS = ["autoUpdate", "preferInstalled"];

interface InstallOptions {
  version?: string;
  noLink: boolean;
}

export async function runInstall(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.runnerForm} install [<version>] [--no-link]\n`;
  const options = parseInstallArgs(ctx, args, usage);
  if (options === undefined) return 0;
  try {
    assertSupportedPlatform();
    const store = storeOf(ctx.home);
    if (options.version === undefined) await setUpInstall(ctx, store, options.noLink);
    else await addVersion(ctx, store, options.version);
  } catch (error) {
    throw toPrefixedCliError(error);
  }
  return 0;
}

function parseInstallArgs(
  ctx: CommandContext,
  args: string[],
  usage: string,
): InstallOptions | undefined {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        help: { type: "boolean", short: "h", default: false },
        "no-link": { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: true,
    } as const),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return;
  }
  if (positionals.length > 1)
    throw new CliError(`Unexpected argument: ${positionals[1]}\n\n${usage}`);
  const [version] = positionals;
  if (version !== undefined && !CLI_VERSION_PATTERN.test(version))
    throw new CliError(`Error: ${version} is not an exact version, such as 1.2.3.\n\n${usage}`);
  return { version, noLink: values["no-link"] };
}

function assertSupportedPlatform(): void {
  if (process.platform !== "win32") return;
  throw new CliError(
    "Error: the installer does not support native Windows. Run AlignFirst in WSL, or use the " +
      "`npx` variant of the skills.",
  );
}

/**
 * In one hold of the store lock: enables the installed CLI in the settings, adds the running
 * release, makes it the default unless a newer complete release is, links it, then writes the
 * install record, which completes the install.
 */
async function setUpInstall(ctx: CommandContext, store: Store, noLink: boolean): Promise<void> {
  const runtime = runningRuntime();
  const installed: RuntimeRecord = { kind: runtime.kind, path: realpathSync(runtime.path) };
  const { defaultVersion, entry } = await withStoreLock(store, () => {
    // First: an invalid settings file fails before any change to the store. Without a complete
    // install, both settings have no effect.
    enableInstalledCli(ctx.home);
    if (!hasRelease(store, ctx.version)) announceAddition(ctx, store, ctx.version);
    addReleaseUnderLock(store, ctx.version, runtime, ctx.env);
    const current = readDefaultVersion(store);
    const defaultVersion = selectDefault(store, current, ctx.version);
    if (defaultVersion !== current) writeDefaultVersion(store, defaultVersion);
    writeLauncher(store, installed);
    const entry = linkPathEntry(ctx, store, noLink);
    writeInstallRecord(store, {
      schemaVersion: 1,
      runtime: installed,
      ...(entry === undefined ? {} : { pathEntry: entry.path }),
    });
    return { defaultVersion, entry };
  });
  writeSummary(ctx, store, defaultVersion, entry);
}

/** The installation takes a while: it says so first. */
function announceAddition(ctx: CommandContext, store: Store, version: string): void {
  ctx.stderr.write(`Adding alignfirst ${version} to ${store.root}…\n`);
}

/** Requires the store lock and the running release. A newer default stays when it is complete. */
function selectDefault(store: Store, current: string | undefined, running: string): string {
  const keepsCurrent =
    current !== undefined && compareVersions(current, running) > 0 && hasRelease(store, current);
  return keepsCurrent ? current : running;
}

/**
 * Reuses the recorded entry while it is valid. With `--no-link`, creates none and keeps a recorded
 * one that still links to the launcher.
 */
function linkPathEntry(ctx: CommandContext, store: Store, noLink: boolean): PathEntry | undefined {
  const recorded = readInstallRecord(store)?.pathEntry;
  const path = ctx.env.PATH ?? "";
  if (noLink) {
    if (recorded === undefined || !resolvesTo(recorded, store.launcher)) return;
    return recordedPathEntry(recorded, path);
  }
  const entry =
    recorded !== undefined && isReusableEntry(recorded, store.launcher)
      ? recordedPathEntry(recorded, path)
      : selectPathEntry(ctx.home, path);
  linkLauncher(entry.path, store.launcher);
  return entry;
}

/** Each key only when it is absent: an explicit `false` stays. */
function enableInstalledCli(home: string): void {
  updateSettingsFile(home, (settings) => {
    const absent = ENABLED_SETTINGS.filter((key) => !Object.hasOwn(settings, key));
    for (const key of absent) settings[key] = true;
    return absent.length > 0;
  });
}

function writeSummary(
  ctx: CommandContext,
  store: Store,
  defaultVersion: string,
  entry: PathEntry | undefined,
): void {
  const lines = [`Installed alignfirst ${ctx.version} in ${store.root}.`];
  if (defaultVersion !== ctx.version)
    lines.push(`The default release stays ${defaultVersion}, the newer one.`);
  lines.push(`Launcher: ${store.launcher}`);
  if (entry !== undefined) lines.push(`Linked as ${entry.path}.`);
  lines.push("", "Next steps:");
  if (entry === undefined)
    lines.push(`- Put the launcher on PATH, or call it by its path: ${store.launcher}`);
  else if (!entry.onPath)
    lines.push(
      "- Add this line to your shell profile, then open a new shell:",
      `  export PATH="${dirname(entry.path)}:$PATH"`,
    );
  const skillsInstall = renderSkillsInstall(skillsCommand(callerInvocation(ctx)));
  lines.push("- Install the skills:", `  ${skillsInstall.replaceAll("\n", "\n  ")}`);
  ctx.stdout.write(`${lines.join("\n")}\n`);
}

/** Adds one exact release to an existing install, and changes nothing else. */
async function addVersion(ctx: CommandContext, store: Store, version: string): Promise<void> {
  requireInstall(store, ctx.runnerForm);
  if (hasRelease(store, version)) {
    ctx.stdout.write(`alignfirst ${version} is already in ${store.root}.\n`);
    return;
  }
  announceAddition(ctx, store, version);
  await addRelease(store, version, runningRuntime(), ctx.env);
  ctx.stdout.write(`Added alignfirst ${version} to ${store.root}.\n`);
}
