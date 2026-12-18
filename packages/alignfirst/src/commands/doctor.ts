import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { inspectCliPins } from "../cli-pin.js";
import { inspectPiJobs } from "../code/pi-jobs-check.js";
import type { CommandContext } from "../context.js";
import { resolveDefaultBranch } from "../default-branch.js";
import { errorMessage } from "../errors.js";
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
import { invalidSettingsFile, settingsOf } from "../settings.js";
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
import {
  type InspectionLine as DoctorLine,
  inspectGlobalSkills,
  inspectMissingRepository,
} from "../inspection.js";
import {
  describeInstructions,
  describeLegacySections,
  type InstructionReport,
  inspectInstructions,
} from "../setup/instruction-status.js";

export function runDoctor(ctx: CommandContext, args: string[]): number {
  const usage = `Usage: ${ctx.form} doctor\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  writeMachineChecks(ctx);
  ctx.stdout.write("\n");
  writeProjectChecks(ctx);
  return 0;
}

function writeMachineChecks(ctx: CommandContext): void {
  ctx.stdout.write("# Machine\n");
  writeSection(ctx, "CLI", () => inspectCli(ctx));
  writeSection(ctx, "CLI version", () => inspectCliPins(ctx));
  writeSection(ctx, "Settings", () => inspectSettings(ctx));
  writeSection(ctx, "Companion registry", () => inspectCompanionRegistry(ctx));
  writeSection(ctx, "Docmap", () => [
    { level: "ok", text: `embedded docmap ${readDocmapVersion()}` },
  ]);
  writeSection(ctx, "Skills", () => inspectGlobalSkills(ctx));
  writeSection(ctx, "Pi", () => inspectPiJobs(ctx));
  writeSection(ctx, "Legacy names", () => inspectLegacyNames(ctx));
}

function writeSection(ctx: CommandContext, section: string, inspect: () => DoctorLine[]): void {
  let lines: DoctorLine[];
  try {
    lines = inspect();
  } catch (error) {
    lines = [{ level: "error", text: firstLine(errorMessage(error)) }];
  }
  for (const line of lines) ctx.stdout.write(`[${line.level}] ${section}: ${line.text}\n`);
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0];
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

/** An invalid settings file blocks every command but the diagnosis ones. */
function inspectSettings(ctx: CommandContext): DoctorLine[] {
  const problem = invalidSettingsFile(ctx);
  if (problem !== undefined)
    return [{ level: "error", text: `${problem}; commands refuse to run` }];
  const { path } = settingsOf(ctx);
  return [{ level: "ok", text: `${path} (${existsSync(path) ? "present" : "absent"})` }];
}

function inspectCompanionRegistry(ctx: CommandContext): DoctorLine[] {
  const path = registryPath(ctx.home);
  return [
    { level: "ok", text: `${existsSync(path) ? "valid" : "absent"} (${path})` },
    ...strayRegistryKeys(ctx.home).map(describeStrayKey),
    ...sharedCompanionDirs(ctx.home).map(describeSharedDir),
    ...nestedCompanionDirs(ctx.home).map(describeNestedDir),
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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
function writeProjectChecks(ctx: CommandContext): void {
  ctx.stdout.write("# Project\n");
  const missing = inspectMissingRepository(ctx, "project checks");
  if (missing !== undefined) {
    writeSection(ctx, "Git", () => [missing]);
    return;
  }
  writeSection(ctx, "Git", () => inspectGit(ctx));
  writeSection(ctx, "alignfirst", () => inspectProjectConfig(ctx));
  writeSection(ctx, "Workspace", () => inspectWorkspace(ctx));
  writeSection(ctx, "Companion", () => inspectProjectCompanion(ctx));
  writeSection(ctx, "Assistant", () => [
    {
      level: "ok",
      text: `profile ${layoutOf(ctx).assistant?.profile ?? "none"}`,
    },
  ]);
  writeSection(ctx, "Instructions", () => inspectInstructionFiles(ctx));
  writeSection(ctx, "Work files", () => inspectPlans(ctx));
  writeSection(ctx, "Docmap", () => [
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
  const mode = resolvePlansMode(ctx.cwd, layoutOf(ctx).locations[".plans"], ctx.form, ctx.home);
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
