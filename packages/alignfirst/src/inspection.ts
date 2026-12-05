import { renderCommand } from "@alignfirst/docmap/invocation";
import {
  findInstalledSkill,
  type InstalledSkill,
  resolveSkillRoots,
  SKILLS_UPDATE_ARGS,
  skillsCommand,
} from "@alignfirst/docmap/skills";

import type { CommandContext } from "./context.js";
import { COMMAND_SKILLS, callerInvocation } from "./skills.js";

export interface InspectionLine {
  level: "ok" | "info" | "warn" | "error";
  text: string;
}

export function inspectGlobalSkills(ctx: CommandContext): InspectionLine[] {
  const roots = resolveSkillRoots(ctx);
  const expected: ExpectedSkill = {
    runningVersion: ctx.version,
    update: renderCommand(skillsCommand(callerInvocation(ctx)), SKILLS_UPDATE_ARGS),
  };
  const alignfirst = findInstalledSkill(roots, "alignfirst");
  const alignfirstLine: InspectionLine =
    alignfirst === undefined
      ? { level: "ok", text: "alignfirst none" }
      : describeInstalledSkill("alignfirst", alignfirst, expected);
  const aligndevLine = describeAligndevSkill(findInstalledSkill(roots, "aligndev"));
  const commands = COMMAND_SKILLS.map((name) => ({
    name,
    installed: findInstalledSkill(roots, name),
  }));
  if (commands.every(({ installed }) => installed === undefined))
    return [alignfirstLine, aligndevLine, { level: "ok", text: "no command skill installed" }];
  return [
    alignfirstLine,
    aligndevLine,
    ...commands.map((command) => describeCommandSkill(command, expected)),
  ];
}

interface ExpectedSkill {
  /** The `alignfirst` version a pinned command skill or `alignfirst` skill should launch. */
  runningVersion: string;
  update: string;
}

// The aligndev skill pins an aligndev version: it is shown without comparison.
function describeAligndevSkill(installed: InstalledSkill | undefined): InspectionLine {
  if (installed === undefined) return { level: "info", text: "aligndev none" };
  return {
    level: "info",
    text: `aligndev ${installed.version ?? "unknown"} ${describePin(installed)} (${installed.root})`,
  };
}

interface CommandSkill {
  name: string;
  installed: InstalledSkill | undefined;
}

function describeCommandSkill(
  { name, installed }: CommandSkill,
  expected: ExpectedSkill,
): InspectionLine {
  if (installed === undefined) return { level: "warn", text: `${name} missing` };
  return describeInstalledSkill(name, installed, expected);
}

function describeInstalledSkill(
  name: string,
  installed: InstalledSkill,
  { runningVersion, update }: ExpectedSkill,
): InspectionLine {
  const version = installed.version ?? "unknown";
  const major = majorOf(installed.version);
  if (major === undefined || major < 5)
    return { level: "warn", text: `${name} ${version} predates v5; update: ${update}` };
  if (installed.cliVersion !== undefined && installed.cliVersion !== runningVersion)
    return {
      level: "warn",
      text: `${name} ${version} pins alignfirst ${installed.cliVersion}, but alignfirst ${runningVersion} is running; update: ${update}`,
    };
  return { level: "ok", text: `${name} ${version} ${describePin(installed)} (${installed.root})` };
}

function describePin(installed: InstalledSkill): string {
  return installed.cliVersion === undefined ? "unpinned" : `pinned to ${installed.cliVersion}`;
}

function majorOf(version: string | undefined): number | undefined {
  if (version === undefined) return;
  const match = /^(\d+)\./.exec(version);
  return match === null ? undefined : Number(match[1]);
}
