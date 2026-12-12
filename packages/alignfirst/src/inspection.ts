import { renderCommand } from "@alignfirst/docmap/invocation";

import type { CommandContext } from "./context.js";
import { readInstall, storeOf } from "./install/store.js";
import {
  ASSISTANT_SKILL,
  COMMAND_SKILLS,
  callerInvocation,
  DISPATCHER_SKILL,
  findInstalledSkill,
  type InstalledSkill,
  resolveSkillRoots,
  SKILLS_UPDATE_ARGS,
  skillsCommand,
} from "./skills.js";

export interface InspectionLine {
  level: "ok" | "info" | "warn" | "error";
  text: string;
}

export function inspectGlobalSkills(ctx: CommandContext): InspectionLine[] {
  const roots = resolveSkillRoots(ctx);
  const update = renderCommand(skillsCommand(callerInvocation(ctx)), SKILLS_UPDATE_ARGS);
  const alignfirst = findInstalledSkill(roots, "alignfirst");
  const alignfirstLine: InspectionLine =
    alignfirst === undefined
      ? { level: "ok", text: "alignfirst none" }
      : describeInstalledSkill("alignfirst", alignfirst, update);
  const assistant = findInstalledSkill(roots, ASSISTANT_SKILL);
  const dispatcher = findInstalledSkill(roots, DISPATCHER_SKILL);
  const optionalLines = [
    describeOptionalSkill(ASSISTANT_SKILL, assistant),
    describeOptionalSkill(DISPATCHER_SKILL, dispatcher),
  ];
  const commands = COMMAND_SKILLS.map((name) => ({
    name,
    installed: findInstalledSkill(roots, name),
  }));
  const install = inspectSkillsInstall(ctx, [
    alignfirst,
    assistant,
    dispatcher,
    ...commands.map(({ installed }) => installed),
  ]);
  if (commands.every(({ installed }) => installed === undefined))
    return [
      alignfirstLine,
      ...optionalLines,
      { level: "ok", text: "no command skill installed" },
      ...install,
    ];
  return [
    alignfirstLine,
    ...optionalLines,
    ...commands.map((command) => describeCommandSkill(command, update)),
    ...install,
  ];
}

/** A runner-free skill calls the installed CLI: it needs the install. */
function inspectSkillsInstall(
  ctx: CommandContext,
  skills: (InstalledSkill | undefined)[],
): InspectionLine[] {
  if (!skills.some((skill) => skill?.runnerFree === true)) return [];
  if (readInstall(storeOf(ctx.home)) !== undefined) return [];
  return [
    {
      level: "warn",
      text: `the skills call the installed CLI, which is absent; install it: ${ctx.runnerForm} install`,
    },
  ];
}

/** A skill that nothing expects: reported, absent or installed, without a judgement. */
function describeOptionalSkill(
  name: string,
  installed: InstalledSkill | undefined,
): InspectionLine {
  if (installed === undefined) return { level: "info", text: `${name} none` };
  return { level: "info", text: `${name} ${installed.version ?? "unknown"} (${installed.root})` };
}

interface CommandSkill {
  name: string;
  installed: InstalledSkill | undefined;
}

function describeCommandSkill({ name, installed }: CommandSkill, update: string): InspectionLine {
  if (installed === undefined) return { level: "warn", text: `${name} missing` };
  return describeInstalledSkill(name, installed, update);
}

function describeInstalledSkill(
  name: string,
  installed: InstalledSkill,
  update: string,
): InspectionLine {
  const version = installed.version ?? "unknown";
  const major = majorOf(installed.version);
  if (major === undefined || major < 5)
    return {
      level: "warn",
      text: `${name} ${version} predates v5; update: ${update}`,
    };
  return { level: "ok", text: `${name} ${version} (${installed.root})` };
}

function majorOf(version: string | undefined): number | undefined {
  if (version === undefined) return;
  const match = /^(\d+)\./.exec(version);
  return match === null ? undefined : Number(match[1]);
}
