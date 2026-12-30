import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { ALIGNFIRST_HOME_VARIABLE } from "../alignfirst-home.js";
import { inspectCliPins } from "../cli-pin.js";
import { buildNativeEnv, enabledCodingProfiles } from "../code/code-config.js";
import type { CommandContext } from "../context.js";
import { resolveDefaultBranch } from "../default-branch.js";
import { errorMessage } from "../errors.js";
import { countPendingFeedback } from "../feedback/feedback-store.js";
import type { InspectedProfile } from "../harness/adapter.js";
import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import { CODING_AGENTS, type CodingAgentId } from "../harness/registry.js";
import { isRecord } from "../json-value.js";
import {
  describeLegacyRuntime,
  detectLegacyRuntime,
  upgradeDataDirCommand,
} from "../legacy-runtime.js";
import { describeLegacyName, detectLegacyNames, upgradeCommand } from "../legacy-names.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { resolvePlansMode } from "../plans/mode.js";
import { findStoppedRebase } from "../plans/rebase.js";
import { resolveProjectConfig } from "../project-config.js";
import { invalidSettingsFile, loadAssistantSettings, settingsOf } from "../settings.js";
import {
  type CompanionLayout,
  type NestedCompanionDir,
  nestedCompanionDirs,
  registryPath,
  sharedCompanionDirs,
  strayRegistryKeys,
  ITEM_NAMES,
  type ItemName,
  layoutOf,
  type ProjectLayout,
  readableLayout,
  renderItemLocation,
} from "../project-layout.js";
import { storePath, withStoreDatabase } from "../store/database.js";
import { inspectGlobalSkills, inspectMissingRepository } from "../inspection.js";
import type { InspectionLine as DoctorLine } from "../inspection-line.js";
import {
  describeInstructions,
  describeLegacySections,
  type InstructionReport,
  inspectInstructions,
} from "../setup/instruction-status.js";

export async function runDoctor(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = `Usage: ${ctx.form} doctor\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  await writeMachineChecks(ctx);
  ctx.stdout.write("\n");
  await writeProjectChecks(ctx);
  return 0;
}

async function writeMachineChecks(ctx: CommandContext): Promise<void> {
  ctx.stdout.write("# Machine\n");
  await writeSection(ctx, "CLI", () => inspectCli(ctx));
  await writeSection(ctx, "CLI version", () => inspectCliPins(ctx));
  await writeSection(ctx, "AlignFirst home", () => inspectAlignfirstHome(ctx));
  await writeSection(ctx, "Settings", () => inspectSettings(ctx));
  await writeSection(ctx, "Companion registry", () => inspectCompanionRegistry(ctx));
  await writeSection(ctx, "Docmap", () => [
    { level: "ok", text: `embedded docmap ${readDocmapVersion()}` },
  ]);
  await writeSection(ctx, "Skills", () => inspectGlobalSkills(ctx));
  await writeHarnessSections(ctx);
  await writeSection(ctx, "Feedback", () => inspectFeedback(ctx));
  await writeSection(ctx, "Legacy names", () => inspectLegacyNames(ctx));
}

async function writeSection(
  ctx: CommandContext,
  section: string,
  inspect: () => DoctorLine[] | Promise<DoctorLine[]>,
): Promise<void> {
  let lines: DoctorLine[];
  try {
    lines = await inspect();
  } catch (error) {
    lines = [{ level: "error", text: firstLine(errorMessage(error)) }];
  }
  for (const line of lines) ctx.stdout.write(`[${line.level}] ${section}: ${line.text}\n`);
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0];
}

/** One section per coding agent whose adapter inspects its profiles. */
async function writeHarnessSections(ctx: CommandContext): Promise<void> {
  for (const { id, name } of CODING_AGENTS) {
    const { inspect } = HARNESS_ADAPTERS[id];
    if (inspect === undefined) continue;
    await writeSection(ctx, name, () => inspect(inspectedProfiles(ctx, id), ctx));
  }
}

/** The enabled profiles of the harness; an invalid settings file has none. */
function inspectedProfiles(ctx: CommandContext, harness: CodingAgentId): InspectedProfile[] {
  const { settings } = loadAssistantSettings(ctx);
  if (settings.invalidFile !== undefined) return [];
  return enabledCodingProfiles(settings)
    .filter(({ profile }) => profile.harness === harness)
    .map(({ name, profile }) => ({
      name,
      profile,
      env: buildNativeEnv(ctx.env, profile, harness),
    }));
}

function inspectCli(ctx: CommandContext): DoctorLine[] {
  // After a handover, `process.argv[1]` is the entry of the launching release.
  const invokedPath =
    ctx.workspaceInvocation?.entryPoint ?? process.argv[1] ?? fileURLToPath(import.meta.url);
  return [
    {
      level: "ok",
      text: `${ctx.version}, ${realpathSync(invokedPath)}, launched as ${ctx.form}`,
    },
  ];
}

function inspectAlignfirstHome({ alignfirstHome }: CommandContext): DoctorLine[] {
  const origin = alignfirstHome.fromVariable ? ALIGNFIRST_HOME_VARIABLE : "default";
  return [{ level: "ok", text: `${alignfirstHome.path} (${origin})` }];
}

/** An invalid settings file blocks every command but the diagnosis ones. */
function inspectSettings(ctx: CommandContext): DoctorLine[] {
  const problem = invalidSettingsFile(ctx);
  if (problem !== undefined)
    return [{ level: "error", text: `${problem}; commands refuse to run` }];
  const { path } = settingsOf(ctx);
  return [{ level: "ok", text: `${path} (${existsSync(path) ? "present" : "absent"})` }];
}

function inspectCompanionRegistry(ctx: CommandContext): DoctorLine[] {
  const path = registryPath(ctx.alignfirstHome);
  return [
    { level: "ok", text: `${existsSync(path) ? "valid" : "absent"} (${path})` },
    ...strayRegistryKeys(ctx).map(describeStrayKey),
    ...sharedCompanionDirs(ctx).map(describeSharedDir),
    ...nestedCompanionDirs(ctx).map(describeNestedDir),
  ];
}

function describeStrayKey(key: string): DoctorLine {
  return { level: "warn", text: `key ${key} names no git main worktree (ignored)` };
}

function describeSharedDir({ dir, keys }: { dir: string; keys: string[] }): DoctorLine {
  return { level: "warn", text: `keys ${keys.join(", ")} share the companion directory ${dir}` };
}

function describeNestedDir({ dir, keys, outerDir, outerKeys }: NestedCompanionDir): DoctorLine {
  return {
    level: "warn",
    text:
      `companion directory ${dir} (${keys.join(", ")}) is inside ` +
      `${outerDir} (${outerKeys.join(", ")})`,
  };
}

function readDocmapVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg: unknown = require("@alignfirst/docmap/package.json");
  if (!isRecord(pkg) || typeof pkg.version !== "string")
    throw new Error("@alignfirst/docmap package.json has no version");
  return pkg.version;
}

async function inspectFeedback(ctx: CommandContext): Promise<DoctorLine[]> {
  if (!existsSync(storePath(ctx.alignfirstHome))) return [];
  const pending = await withStoreDatabase(ctx.alignfirstHome, countPendingFeedback);
  if (pending === 0) return [];
  return [{ level: "ok", text: `${pending} pending; list: ${ctx.form} feedback list` }];
}

// compat(aligndev): remove in v1
function inspectLegacyNames(ctx: CommandContext): DoctorLine[] {
  return detectLegacyNames(ctx).map(
    (signal): DoctorLine => ({
      level: "warn",
      text: `${describeLegacyName(signal)}; upgrade guide: ${upgradeCommand(ctx.form)}`,
    }),
  );
}

/** Outside a Git repository, the `Git` section stands for every project check. */
async function writeProjectChecks(ctx: CommandContext): Promise<void> {
  ctx.stdout.write("# Project\n");
  const missing = inspectMissingRepository(ctx, "project checks");
  if (missing !== undefined) {
    await writeSection(ctx, "Git", () => [missing]);
    return;
  }
  await writeSection(ctx, "Git", () => inspectGit(ctx));
  await writeSection(ctx, "alignfirst", () => inspectProjectConfig(ctx));
  await writeSection(ctx, "Workspace", () => inspectWorkspace(ctx));
  await writeSection(ctx, "Companion", () => inspectProjectCompanion(ctx));
  await writeSection(ctx, "Assistant", () => [
    {
      level: "ok",
      text: `profile ${layoutOf(ctx).assistant?.profile ?? "none"}`,
    },
  ]);
  await writeSection(ctx, "Instructions", () => inspectInstructionFiles(ctx));
  await writeSection(ctx, "Work files", () => inspectPlans(ctx));
  await writeSection(ctx, "Docmap", () => [
    { level: "ok", text: `docs/ ${layoutOf(ctx).locations.docs.exists ? "present" : "none"}` },
  ]);
}

/** Tolerates an invalid project configuration: the `alignfirst` section reports it. */
function inspectGit(ctx: CommandContext): DoctorLine[] {
  const branch = resolveDefaultBranch(ctx.cwd, readableLayout(ctx)?.projectConfig?.config);
  if (branch === undefined) return [{ level: "warn", text: "default branch unresolved" }];
  const source = branch.source === "config" ? "git.defaultBranch" : `cached ${branch.remote}/HEAD`;
  return [{ level: "ok", text: `default branch ${branch.name} (${source})` }];
}

function inspectProjectConfig(ctx: CommandContext): DoctorLine[] {
  const layout = layoutOf(ctx);
  const present = resolveProjectConfig(layout) !== undefined;
  return [
    {
      level: "ok",
      text: `${layout.locations.alignfirst.path} (${present ? "present" : "missing"})`,
    },
  ];
}

function inspectWorkspace(ctx: CommandContext): DoctorLine[] {
  const layout = layoutOf(ctx);
  const location = layout.locations.alignfirst;
  return [
    { level: "ok", text: `${location.path} (${location.exists ? "present" : "missing"})` },
    ...detectLegacyRuntime(layout.storage).map(
      (signal): DoctorLine => ({
        level: "warn",
        text: `${describeLegacyRuntime(signal)}; upgrade guide: ${upgradeDataDirCommand(ctx.form)}`,
      }),
    ),
  ];
}

function inspectProjectCompanion(ctx: CommandContext): DoctorLine[] {
  const layout = layoutOf(ctx);
  const { companion } = layout;
  if (companion === null) return [{ level: "ok", text: "none" }];
  return [
    { level: "ok", text: `key ${companion.key}` },
    { level: "ok", text: `directory ${companion.dir}${companion.exists ? "" : " (missing)"}` },
    ...ITEM_NAMES.map((name) => describeItem(name, layout, companion)),
  ];
}

function describeItem(
  name: ItemName,
  layout: ProjectLayout,
  companion: CompanionLayout,
): DoctorLine {
  const location = layout.locations[name];
  const setting = companion.items[name];
  const missingCopy =
    setting === "companion" && !location.exists && name !== "assistantInstructionsFile";
  return {
    level: missingCopy ? "warn" : "ok",
    text: renderItemLocation(name, location, setting),
  };
}

function inspectInstructionFiles(ctx: CommandContext): DoctorLine[] {
  const report = inspectInstructions(ctx);
  return [
    { level: instructionLevel(report), text: describeInstructions(ctx, report) },
    ...describeLegacySections(ctx, report).map((text): DoctorLine => ({ level: "warn", text })),
  ];
}

function instructionLevel({ status }: InstructionReport): DoctorLine["level"] {
  if (status === "current" || status === "global") return "ok";
  return status === "absent" ? "info" : "warn";
}

function inspectPlans(ctx: CommandContext): DoctorLine[] {
  const mode = resolvePlansMode(ctx.cwd, layoutOf(ctx).locations[".plans"], ctx.form, ctx);
  if (mode.kind === "shared" && findStoppedRebase(mode.repoToplevel) !== undefined)
    return [
      { level: "error", text: `rebase stopped on a conflict in ${mode.repoToplevel}` },
      {
        level: "error",
        text: `git -C ${mode.repoToplevel} add -A && git -C ${mode.repoToplevel} rebase --continue`,
      },
      {
        level: "error",
        text: `To abandon the rebase and return the branch to its state before the pull, keeping the local commits: git -C ${mode.repoToplevel} rebase --abort`,
      },
    ];
  return [
    {
      level: "ok",
      text: mode.kind === "shared" ? `shared (${mode.repoToplevel})` : "local",
    },
  ];
}
