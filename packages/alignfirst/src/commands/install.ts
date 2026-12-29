import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import type { AlignfirstHome } from "../alignfirst-home.js";
import { CliError, toPrefixedCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { addRelease, addReleaseUnderLock } from "../install/add-release.js";
import {
  findBinaryOnPath,
  isReusableEntry,
  linkLauncher,
  resolvesTo,
  runsLauncher,
  selectPathEntry,
  writeLauncher,
} from "../install/launcher.js";
import { runningRuntime } from "../install/package-manager.js";
import {
  appendToProfile,
  type PathSetup,
  pathSetupOf,
  profileHoldsLine,
} from "../install/shell-profile.js";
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
import { COMMAND_SKILLS, MANAGED_SKILLS } from "../skills.js";
import { isSkillInstalled } from "../skills/locations.js";
import {
  describeConflict,
  type SkillsManagement,
  skillsManagementOf,
} from "../skills/management.js";
import { refreshSkills } from "../skills/operations.js";
import type { SkillsReport } from "../skills/report.js";
import { runSkillsStep, writeSkillsStep } from "../skills/step.js";

const ENABLED_SETTINGS = ["autoUpdate", "preferInstalled"];
const YES_ANSWERS = ["", "y", "yes"];
const NO_ANSWERS = ["n", "no"];
/** The command that the install puts on `PATH`, for the commands it suggests. */
const INSTALLED_FORM = "alignfirst";

interface InstallOptions {
  version?: string;
  noLink: boolean;
  withCommandSkills: boolean;
  skipSignatureCheck: boolean;
}

export async function runInstall(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.runnerForm} install [<version>] [--no-link] [--with-command-skills] [--skip-signature-check]\n`;
  const options = parseInstallArgs(ctx, args, usage);
  if (options === undefined) return 0;
  try {
    assertSupportedPlatform();
    const store = storeOf(ctx.home);
    if (options.version === undefined) await setUpInstall(ctx, store, options);
    else await addVersion(ctx, store, options.version, options.skipSignatureCheck);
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
        "with-command-skills": { type: "boolean", default: false },
        "skip-signature-check": { type: "boolean", default: false },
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
  return {
    version,
    noLink: values["no-link"],
    withCommandSkills: values["with-command-skills"],
    skipSignatureCheck: values["skip-signature-check"],
  };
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
 * release, makes it the default unless a newer complete release is, links it, writes the install
 * record, which completes the install, then, with `--with-command-skills`, installs the command
 * skills of the running release.
 */
async function setUpInstall(
  ctx: CommandContext,
  store: Store,
  { noLink, withCommandSkills, skipSignatureCheck }: InstallOptions,
): Promise<void> {
  const runtime = runningRuntime();
  const installed: RuntimeRecord = { kind: runtime.kind, path: realpathSync(runtime.path) };
  const { defaultVersion, entry, skills } = await withStoreLock(store, () => {
    // First: an invalid settings file fails before any change to the store. Without a complete
    // install, both settings have no effect.
    enableInstalledCli(ctx.alignfirstHome);
    if (!hasRelease(store, ctx.version)) announceAddition(ctx, store, ctx.version);
    addReleaseUnderLock(store, ctx.version, runtime, ctx.env, { skipSignatureCheck });
    const current = readDefaultVersion(store);
    const defaultVersion = selectDefault(store, current, ctx.version);
    if (defaultVersion !== current) writeDefaultVersion(store, defaultVersion);
    writeLauncher(store, installed);
    const entry = linkPathEntry(ctx, store, noLink);
    writeInstallRecord(store, {
      schemaVersion: 1,
      runtime: installed,
      ...(entry === undefined ? {} : { pathEntry: entry }),
    });
    const skills = runInstallSkillsStep(ctx, withCommandSkills);
    return { defaultVersion, entry, skills };
  });
  writeInstalled(ctx, store, {
    defaultVersion,
    runtime: installed,
    entry,
    noLink,
    withCommandSkills,
  });
  writeInstallSkillsStep(ctx, skills, noLink);
  const pathStep = await preparePathStep(ctx, store, entry);
  writeNextSteps(ctx, [...pathStep, ...skillsNextStep(skills)]);
  if (!noLink) writeOnboarding(ctx);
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
function linkPathEntry(ctx: CommandContext, store: Store, noLink: boolean): string | undefined {
  const recorded = readInstallRecord(store)?.pathEntry;
  if (noLink) {
    if (recorded === undefined || !resolvesTo(recorded, store.launcher)) return;
    return recorded;
  }
  const entry =
    recorded !== undefined && isReusableEntry(recorded, store.launcher)
      ? recorded
      : selectPathEntry(ctx.home, ctx.env.PATH ?? "");
  linkLauncher(entry, store.launcher);
  return entry;
}

/** Each key only when it is absent: an explicit `false` stays. */
function enableInstalledCli(alignfirstHome: AlignfirstHome): void {
  updateSettingsFile(alignfirstHome, (settings) => {
    const absent = ENABLED_SETTINGS.filter((key) => !Object.hasOwn(settings, key));
    for (const key of absent) settings[key] = true;
    return absent.length > 0;
  });
}

/** What `install` prints about the skills: the report of `--with-command-skills`, else hints. */
interface InstallSkillsStep {
  report?: SkillsReport;
  /** A plain install in the `conflict` state. */
  warning?: string;
  /** A plain install left installed skills as they are. */
  untouched?: boolean;
  /** A plain install found no command skill. */
  suggestsInstall?: boolean;
}

/**
 * Requires the store lock and the install record. Without `--with-command-skills`, changes no
 * skill.
 */
function runInstallSkillsStep(ctx: CommandContext, withCommandSkills: boolean): InstallSkillsStep {
  // The suggested commands run the launcher that this install sets up.
  const installedCtx = { ...ctx, form: INSTALLED_FORM };
  if (withCommandSkills)
    return { report: runSkillsStep(() => refreshSkills(installedCtx, COMMAND_SKILLS)) };
  let management: SkillsManagement;
  try {
    management = skillsManagementOf(ctx);
  } catch {
    // An invalid `manageSkills` or an unreadable lock: a plain install has nothing to say.
    return {};
  }
  if (management.state === "disabled") return {};
  if (management.state === "conflict")
    return { warning: describeConflict(installedCtx, management.lock) };
  return {
    untouched: MANAGED_SKILLS.some((name) => isSkillInstalled(ctx.home, name)),
    suggestsInstall: !COMMAND_SKILLS.some((name) => isSkillInstalled(ctx.home, name)),
  };
}

function writeInstallSkillsStep(
  ctx: CommandContext,
  step: InstallSkillsStep,
  noLink: boolean,
): void {
  if (step.report !== undefined) writeSkillsStep(ctx, step.report, { showRestartReminder: noLink });
  if (step.warning !== undefined) ctx.stderr.write(`Warning: ${step.warning}\n`);
  if (step.untouched === true)
    ctx.stdout.write(
      `The installed skills stay as they are: \`${INSTALLED_FORM} skills update\`, or the next ` +
        `\`${INSTALLED_FORM} update\`, refreshes them.\n`,
    );
}

function skillsNextStep(step: InstallSkillsStep): string[] {
  return step.suggestsInstall === true
    ? [`- Install the skills: ${INSTALLED_FORM} skills install`]
    : [];
}

interface InstalledSummary {
  defaultVersion: string;
  runtime: RuntimeRecord;
  entry: string | undefined;
  noLink: boolean;
  withCommandSkills: boolean;
}

function writeInstalled(
  ctx: CommandContext,
  store: Store,
  { defaultVersion, runtime, entry, noLink, withCommandSkills }: InstalledSummary,
): void {
  const lines = [`Installed alignfirst ${ctx.version} in ${store.root}.`];
  if (defaultVersion !== ctx.version)
    lines.push(`The default release stays ${defaultVersion}, the newer one.`);
  lines.push(`Launcher: ${store.launcher}`);
  lines.push(formatRuntimeLine(runtime));
  if (ctx.invocation?.manager === "bun" && runtime.kind === "node") {
    const options = `${noLink ? " --no-link" : ""}${withCommandSkills ? " --with-command-skills" : ""}`;
    lines.push(`To run it on Bun: bunx --bun alignfirst install${options}`);
  }
  if (entry !== undefined) lines.push(`Linked as ${entry}.`);
  ctx.stdout.write(`${lines.join("\n")}\n`);
}

function formatRuntimeLine(runtime: RuntimeRecord): string {
  const name = runtime.kind === "bun" ? "Bun" : "Node.js";
  const version = process.versions.bun ?? process.versions.node;
  return `Runtime: ${name} ${version}, ${runtime.path}`;
}

/**
 * The step that makes `alignfirst` run the launcher, none when it already does. At a terminal, it
 * first offers to add the entry's directory to `PATH` in the shell profile.
 */
async function preparePathStep(
  ctx: CommandContext,
  store: Store,
  entry: string | undefined,
): Promise<string[]> {
  if (entry === undefined)
    return [`- Put the launcher on PATH, or call it by its path: ${store.launcher}`];
  const found = findBinaryOnPath(ctx.env.PATH ?? "");
  if (found !== undefined && runsLauncher(found, store.launcher)) return [];
  if (found !== undefined) ctx.stdout.write(`The alignfirst found first on PATH is ${found}.\n`);
  const directory = dirname(entry);
  const setup = pathSetupOf(directory, ctx.home, ctx.env, process.platform);
  const state = await ensureInProfile(ctx, store, directory, setup);
  if (state === "added")
    return ["- Open a new shell, or run this line in the current one:", `  ${setup.line}`];
  if (state === "present")
    return [
      "- Open a new shell. If alignfirst there is still not the launcher, move this line of " +
        `${setup.profile} below any later line that changes PATH:`,
      `  ${setup.line}`,
    ];
  return [`- Add this line to ${setup.profile}, then open a new shell:`, `  ${setup.line}`];
}

/** Whether the profile held the line already, got it now, or still lacks it. */
type ProfileState = "present" | "added" | "absent";

/** At a terminal, the user can have a missing line added. */
async function ensureInProfile(
  ctx: CommandContext,
  store: Store,
  directory: string,
  setup: PathSetup,
): Promise<ProfileState> {
  if (profileHoldsLine(setup)) {
    ctx.stdout.write(`${setup.profile} already holds the line that adds ${directory} to PATH.\n`);
    return "present";
  }
  if (ctx.stdin.isTTY !== true) return "absent";
  const question = `Add ${directory} to your PATH in ${setup.profile} now? [Y/n] `;
  if (!(await confirm(ctx, question))) return "absent";
  try {
    // Another install may have added the line while this one waited for the answer.
    await withStoreLock(store, () => {
      if (!profileHoldsLine(setup)) appendToProfile(setup);
    });
  } catch (error) {
    ctx.stderr.write(`Could not write ${setup.profile}: ${errorMessage(error)}\n`);
    return "absent";
  }
  ctx.stdout.write(`Added ${directory} to PATH in ${setup.profile}.\n`);
  return "added";
}

/** Enter, `y` and `yes` mean yes; `n`, `no` and an end of input mean no; another answer asks again. */
async function confirm(ctx: CommandContext, question: string): Promise<boolean> {
  ctx.stderr.write(question);
  const answers = createInterface({ input: ctx.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const answer of answers) {
    const normalized = answer.trim().toLowerCase();
    if (YES_ANSWERS.includes(normalized)) return true;
    if (NO_ANSWERS.includes(normalized)) return false;
    ctx.stderr.write(`Answer y or n. ${question}`);
  }
  return false;
}

function writeNextSteps(ctx: CommandContext, steps: string[]): void {
  if (steps.length === 0) return;
  ctx.stdout.write(`${["", "Next steps:", ...steps].join("\n")}\n`);
}

function writeOnboarding(ctx: CommandContext): void {
  ctx.stdout.write(
    "\nRestart your coding agent, open your project, and send:\n\n" +
      `> Run \`${INSTALLED_FORM} setup guide\`. What can I set up?\n`,
  );
}

/** Adds one exact release to an existing install, and changes nothing else. */
async function addVersion(
  ctx: CommandContext,
  store: Store,
  version: string,
  skipSignatureCheck: boolean,
): Promise<void> {
  requireInstall(store, ctx.runnerForm);
  if (hasRelease(store, version)) {
    ctx.stdout.write(`alignfirst ${version} is already in ${store.root}.\n`);
    return;
  }
  announceAddition(ctx, store, version);
  await addRelease(store, version, runningRuntime(), ctx.env, { skipSignatureCheck });
  ctx.stdout.write(`Added alignfirst ${version} to ${store.root}.\n`);
}
