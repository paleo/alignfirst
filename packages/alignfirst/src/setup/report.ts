import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

import { type AlignfirstHome, alignfirstHomeLabel } from "../alignfirst-home.js";
import { CliError } from "../cli-error.js";
import { inspectCliPins } from "../cli-pin.js";
import type { Profile } from "../code/code-settings.js";
import type { CommandContext } from "../context.js";
import { resolveDefaultBranch } from "../default-branch.js";
import { errorMessage } from "../errors.js";
import { gitOutput, gitOutputOrUndefined, linkedMainWorktree } from "../git.js";
import { CODING_AGENTS } from "../harness/registry.js";
import { ignoreState } from "../ignore-state.js";
import { inspectGlobalSkills, inspectMissingRepository } from "../inspection.js";
import type { InspectionLine } from "../inspection-line.js";
import { isPlainObject } from "../json-shape.js";
import { withoutLeadingLauncherBins } from "../launcher-env.js";
import { describeLegacyName, detectLegacyNames, UPGRADE_TOPIC } from "../legacy-names.js";
import {
  describeLegacyRuntime,
  detectLegacyRuntime,
  UPGRADE_DATA_DIR_TOPIC,
} from "../legacy-runtime.js";
import { assertPlansNotProjectTracked } from "../plans/layout.js";
import { resolvePlansMode } from "../plans/mode.js";
import {
  layoutOf,
  projectRoot,
  readableLayout,
  registryFileState,
  registryPath,
} from "../project-layout.js";
import { loadAssistantSettings } from "../settings.js";
import { resolveSkillRoots } from "../skills.js";
import {
  describeInstructions,
  describeLegacySections,
  inspectInstructions,
} from "./instruction-status.js";

const FORMER_CONFIG_FILE = "aligndev.config.json";
const LOCKFILES = [
  ["package-lock.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
] as const;

interface LegacySignal {
  signal: string;
  topic: string;
}

/**
 * Read-only. A failed check reads `error: <message>`: a detection that throws prints its first
 * error line and the report continues.
 */
export function writeStateReport(ctx: CommandContext): void {
  writeMachineState(ctx);
  ctx.stdout.write("\n");
  writeProjectState(ctx);
}

function writeMachineState(ctx: CommandContext): void {
  ctx.stdout.write("# Machine state\n\n");
  writeItem(ctx, "CLI", () => [inspectCliPins(ctx).map(itemText).join("; ")]);
  writeItem(ctx, "Global skills", () => inspectSkillsState(ctx));
  writeItem(ctx, "Assistant", () => inspectAssistant(ctx));
  writeItem(ctx, "Companion registry", () => [
    `${registryFileState(ctx.alignfirstHome)} (${registryPath(ctx.alignfirstHome)})`,
  ]);
  writeItem(ctx, "Legacy", () => inspectLegacy(ctx, readableRoot(ctx)));
}

function itemText({ level, text }: InspectionLine): string {
  return level === "error" ? `error: ${text}` : text;
}

/** Without a project root, the `Git` item reports the failure. */
function readableRoot(ctx: CommandContext): string | undefined {
  try {
    return projectRoot(ctx.cwd);
  } catch {
    return;
  }
}

/** Outside a Git repository, the `Git` item stands for the whole project state. */
function writeProjectState(ctx: CommandContext): void {
  ctx.stdout.write("# Project state\n\n");
  const missing = inspectMissingRepository(ctx, "project items");
  if (missing !== undefined) {
    writeItem(ctx, "Git", () => [itemText(missing)]);
    return;
  }
  const root = projectRoot(ctx.cwd);
  writeItem(ctx, "Git", () => inspectGitState(ctx));
  writeItem(ctx, "Instructions", () => inspectInstructionState(ctx));
  writeItem(ctx, "Configuration", () => inspectConfiguration(ctx));
  writeItem(ctx, "Companion", () => inspectCompanionState(ctx));
  writeItem(ctx, "Work files", () => inspectWorkFiles(ctx, root));
  writeItem(ctx, "Docmap", () => inspectDocs(ctx));
  writeItem(ctx, "Workspace", () => inspectWorkspace(ctx, root));
  writeItem(ctx, "Package manager", () => [detectPackageManager(root)]);
  writeItem(ctx, "Conventions", () => inspectConventions(ctx, root));
  writeItem(ctx, "Paseo", () => inspectPaseo(root));
}

/** The first line follows the item name; the others are nested bullets. */
function writeItem(ctx: CommandContext, item: string, inspect: () => string[]): void {
  let lines: string[];
  try {
    lines = inspect();
  } catch (error) {
    lines = [`error: ${errorMessage(error).split("\n", 1)[0]}`];
  }
  const [text, ...details] = lines;
  ctx.stdout.write(`- ${item}: ${text}\n`);
  for (const detail of details) ctx.stdout.write(`  - ${detail.replaceAll("\n", "\n    ")}\n`);
}

function inspectGitState(ctx: CommandContext): string[] {
  const linked = linkedMainWorktree(ctx.cwd);
  const worktree = linked === undefined ? "main worktree" : `linked worktree of ${linked}`;
  const tree = gitOutput(ctx.cwd, "status", "--porcelain") === "" ? "clean" : "dirty";
  const branch = resolveDefaultBranch(ctx.cwd, readableLayout(ctx)?.projectConfig?.config);
  return [`${worktree}, ${tree} working tree, default branch ${branch?.name ?? "unresolved"}`];
}

function inspectInstructionState(ctx: CommandContext): string[] {
  const report = inspectInstructions(ctx);
  return [describeInstructions(ctx, report), ...describeLegacySections(ctx, report)];
}

function inspectConfiguration(ctx: CommandContext): string[] {
  const { path, in: source, exists } = layoutOf(ctx).locations.alignfirst;
  return [exists ? `${path} (${source})` : `absent (would be created at ${path})`];
}

function inspectCompanionState(ctx: CommandContext): string[] {
  const { companion } = layoutOf(ctx);
  if (companion === null) return ["none"];
  const missing = companion.exists ? "" : ", missing";
  return [`${companion.dir} (defaultLocation ${companion.defaultLocation}${missing})`];
}

function inspectWorkFiles(ctx: CommandContext, root: string): string[] {
  const plans = layoutOf(ctx).locations[".plans"];
  if (!plans.exists) return [`missing (${plans.path})`];
  try {
    assertPlansNotProjectTracked(ctx.cwd, plans, ctx.form);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return [`error: project-tracked (${plans.path})`];
  }
  const mode = resolvePlansMode(ctx.cwd, plans, ctx.form, ctx);
  if (mode.kind === "shared") return [`shared with the clone ${mode.repoToplevel}`];
  if (plans.in === "companion") return [`local, in the companion (${plans.path})`];
  return [`local (${plans.path}), ${ignoreState(root, ".plans")}`];
}

function inspectDocs(ctx: CommandContext): string[] {
  const docs = layoutOf(ctx).locations.docs;
  return [docs.exists ? `docs/ present (${docs.path})` : "docs/ absent"];
}

function inspectWorkspace(ctx: CommandContext, root: string): string[] {
  const layout = layoutOf(ctx);
  const config = layout.projectConfig?.config;
  const declared = config?.workspace !== undefined || config?.devServer !== undefined;
  const facts = [declared ? "recipe declared" : "no recipe"];
  if (layout.storage.in === "project") {
    const runtime = layout.storage.runtimeDirName;
    facts.push(`${runtime} ${ignoreState(root, runtime)}`);
  }
  // compat(local-share): remove in v1
  if (existsSync(join(root, ".local"))) facts.push(`.local ${ignoreState(root, ".local")}`);
  return [facts.join("; ")];
}

function detectPackageManager(root: string): string {
  const manifest = readPackageJson(root);
  if (manifest === undefined) return "none";
  if (typeof manifest.packageManager === "string")
    return `${manifest.packageManager} (packageManager)`;
  const lockfile = LOCKFILES.find(([file]) => existsSync(join(root, file)));
  if (lockfile !== undefined) return `${lockfile[1]} (${lockfile[0]})`;
  return "npm (no lockfile)";
}

function readPackageJson(root: string): Record<string, unknown> | undefined {
  const path = join(root, "package.json");
  if (!existsSync(path)) return;
  const value: unknown = JSON.parse(readFileSync(path, "utf-8"));
  if (!isPlainObject(value)) throw new CliError(`${path} is not a JSON object.`);
  return value;
}

function inspectConventions(ctx: CommandContext, root: string): string[] {
  if (layoutOf(ctx).projectConfig?.config.conventions !== undefined) return ["configured"];
  const branches = gitLines(
    root,
    "for-each-ref",
    "--count=10",
    "--sort=-committerdate",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes",
  );
  const commits = gitLines(root, "log", "-10", "--format=%s");
  return [
    "none configured",
    ...(branches.length === 0 ? [] : [`Branches: ${branches.join(", ")}`]),
    ...commits.map((subject) => `Commit: ${subject}`),
  ];
}

function gitLines(root: string, ...args: string[]): string[] {
  const output = gitOutputOrUndefined(root, ...args);
  if (output === undefined) return [];
  return output.split("\n").filter((line) => line !== "");
}

function inspectLegacy(ctx: CommandContext, root: string | undefined): string[] {
  const signals = detectLegacySignals(ctx, root);
  if (signals.length === 0) return ["none"];
  return [
    `${signals.length} signal${signals.length === 1 ? "" : "s"}`,
    ...signals.map(
      ({ signal, topic }) => `${signal}; upgrade guide: ${ctx.form} setup guide ${topic}`,
    ),
  ];
}

/** Without a root, only the machine signals. */
function detectLegacySignals(ctx: CommandContext, root: string | undefined): LegacySignal[] {
  const inRoot = (names: string[], topic: string) =>
    names
      .filter((name) => root !== undefined && existsSync(join(root, name)))
      .map((name): LegacySignal => ({ signal: name, topic }));
  return [
    ...inRoot([".alignfirst.json", "workspace.mjs", "dev-server.mjs"], "upgrade-workspaces"),
    ...inRoot(["_docs/alignfirst", "_docs/vibe-flow", "_docs/ai-workflow"], "upgrade-v1"),
    ...(root !== undefined && usesPlansShare(root)
      ? [{ signal: "plans-share in package.json", topic: "upgrade-v3" }]
      : []),
    ...resolveSkillRoots(ctx)
      .filter((skillRoot) => existsSync(join(skillRoot, "alignfirst", "references")))
      .map((skillRoot) => ({
        signal: `full-content alignfirst skill in ${skillRoot}`,
        topic: "upgrade-v3",
      })),
    ...(existsSync(join(ctx.home, ".config/alignfirst"))
      ? [{ signal: "~/.config/alignfirst", topic: "upgrade" }]
      : []),
    ...formerConfigSignals(ctx),
    ...(registryHasPaths(ctx.alignfirstHome)
      ? [{ signal: "companion registry with paths", topic: "upgrade" }]
      : []),
    ...guideNameSignals(ctx),
    ...legacyRuntimeSignals(ctx),
    // compat(aligndev): remove in v1
    ...detectLegacyNames(ctx).map(
      (signal): LegacySignal => ({ signal: describeLegacyName(signal), topic: UPGRADE_TOPIC }),
    ),
  ];
}

function formerConfigSignals({ alignfirstHome }: CommandContext): LegacySignal[] {
  if (!existsSync(join(alignfirstHome.path, FORMER_CONFIG_FILE))) return [];
  const signal = `${alignfirstHomeLabel(alignfirstHome)}/${FORMER_CONFIG_FILE}`;
  return [{ signal, topic: "upgrade" }];
}

function usesPlansShare(root: string): boolean {
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = readPackageJson(root);
  } catch {
    // The Package manager item reports an unreadable package.json.
    return false;
  }
  if (manifest === undefined) return false;
  const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  const dependsOn = (name: string) => {
    const section = manifest[name];
    return isPlainObject(section) && Object.hasOwn(section, "plans-share");
  };
  if (sections.some(dependsOn)) return true;
  const scripts = manifest.scripts;
  return (
    isPlainObject(scripts) &&
    Object.values(scripts).some(
      (script) => typeof script === "string" && script.includes("plans-share"),
    )
  );
}

/** Read directly: the layout only warns about `paths`. */
function registryHasPaths(alignfirstHome: AlignfirstHome): boolean {
  const path = registryPath(alignfirstHome);
  if (!existsSync(path)) return false;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    // The Companion item reports an unreadable registry.
    return false;
  }
  return isPlainObject(value) && Object.hasOwn(value, "paths");
}

/** The deprecated property keeps a guide under another name than `ASSISTANTS.md`. */
function guideNameSignals(ctx: CommandContext): LegacySignal[] {
  const layout = readableLayout(ctx);
  if (layout?.projectConfig?.config.assistantInstructionsFile === undefined) return [];
  return [
    {
      signal: `assistantInstructionsFile in ${layout.locations.alignfirst.path}`,
      topic: "upgrade",
    },
  ];
}

function legacyRuntimeSignals(ctx: CommandContext): LegacySignal[] {
  const layout = readableLayout(ctx);
  if (layout === undefined) return [];
  return detectLegacyRuntime(layout.storage).map((signal) => ({
    signal: describeLegacyRuntime(signal),
    topic: UPGRADE_DATA_DIR_TOPIC,
  }));
}

function inspectSkillsState(ctx: CommandContext): string[] {
  return [
    "on disk; the session's skill list shows availability",
    ...inspectGlobalSkills(ctx).map(itemText),
  ];
}

/** Without a deprecation warning: the `Legacy` item reports the old settings file. */
function inspectAssistant(ctx: CommandContext): string[] {
  const { settings, legacy } = loadAssistantSettings(ctx);
  const agents = findOnPath(
    ctx.env.PATH,
    CODING_AGENTS.map(({ executable }) => executable),
  );
  return [
    describeSettingsFile(settings.path, legacy),
    ...(settings.invalidFile === undefined
      ? []
      : [`${settings.invalidFile}; commands refuse to run`]),
    ...Object.entries(settings.code.profiles ?? {}).map(([name, profile]) =>
      describeProfile(name, profile),
    ),
    ...settings.ignored.map(({ diagnostic }) => `ignored: ${diagnostic}`),
    `coding agents on PATH: ${agents.length === 0 ? "none" : agents.join(", ")}`,
  ];
}

function describeSettingsFile(path: string, legacy: boolean): string {
  if (legacy) return `settings ${path} (old file, deprecated)`;
  return existsSync(path) ? `settings ${path}` : "settings absent";
}

function describeProfile(name: string, profile: Profile): string {
  return `profile ${name}: ${profile.harness}${profile.disabled === true ? " (disabled)" : ""}`;
}

/** The coding agents that `code` finds: it drops the bin directories a package runner prepends. */
function findOnPath(path: string | undefined, names: string[]): string[] {
  if (path === undefined) return [];
  const directories = withoutLeadingLauncherBins(path)
    .split(delimiter)
    .filter((dir) => dir !== "");
  return names.filter((name) => directories.some((dir) => isExecutableFile(join(dir, name))));
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function inspectPaseo(root: string): string[] {
  const path = join(root, "paseo.json");
  if (!existsSync(path)) return ["no paseo.json"];
  const value: unknown = JSON.parse(readFileSync(path, "utf-8"));
  const worktree = isPlainObject(value) && isPlainObject(value.worktree) ? value.worktree : {};
  const hook = (name: string) =>
    `${name} hook ${hookCalls(worktree[name], `alignfirst workspace ${name}`) ? "calls" : "does not call"} alignfirst workspace ${name}`;
  return [`paseo.json present; ${hook("setup")}; ${hook("teardown")}`];
}

function hookCalls(hook: unknown, command: string): boolean {
  return JSON.stringify(hook ?? null).includes(command);
}
