import {
  type Invocation,
  type LaunchEvidence,
  invocationCommand,
  readLaunchEvidence,
  resolveInvocation,
} from "@alignfirst/docmap/invocation";
import {
  checkPinnedVersion,
  SettingsError,
  type SkillsUpdateStarter,
} from "@alignfirst/docmap/version-mismatch";
import { renderWorkspaceCommands } from "@alignfirst/workspace";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

import { CliError } from "./cli-error.js";
import { runAssistantInstructions } from "./commands/assistant-instructions.js";
import { runCompanion } from "./commands/companion.js";
import { runConfig } from "./commands/config.js";
import { runContext } from "./commands/context.js";
import { runConventions } from "./commands/conventions.js";
import { runDoctor } from "./commands/doctor.js";
import { runDocmap } from "./commands/docmap.js";
import { runGuide } from "./commands/guide.js";
import { runPlans } from "./commands/plans.js";
import { runSetup } from "./commands/setup.js";
import { runSync } from "./commands/sync.js";
import { runDevCommand, runWorkspaceCommand } from "./commands/workspace.js";
import { runTicket } from "./commands/ticket.js";
import type { CommandContext, Output } from "./context.js";
import { resolveProjectConfig } from "./project-config.js";
import { layoutOf } from "./project-layout.js";
import { COMMAND_SKILLS } from "./skills.js";

const VERSION_EXEMPT_COMMANDS = ["doctor", "setup"];

export interface MainOptions {
  argv?: string[];
  evidence?: LaunchEvidence;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  stdout?: Output;
  stderr?: Output;
  /** Test seam: replaces the detached background skills update. */
  startSkillsUpdate?: SkillsUpdateStarter;
}

export async function main(options?: MainOptions): Promise<number> {
  const argv = options?.argv ?? process.argv;
  const env = options?.env ?? process.env;
  const evidence = options?.evidence ?? {
    ...readLaunchEvidence(),
    env,
    cwd: options?.cwd ?? process.cwd(),
  };
  const invocation = resolveInvocation(
    { packageName: "alignfirst", binaryName: "alignfirst" },
    evidence,
  );
  const invocationForm = invocationCommand(invocation);
  const ctx: CommandContext = {
    cwd: options?.cwd ?? process.cwd(),
    env,
    home: options?.home ?? env.HOME ?? env.USERPROFILE ?? homedir(),
    stdout: options?.stdout ?? process.stdout,
    stderr: options?.stderr ?? process.stderr,
    form: invocationForm.withArgs,
    invocation,
    command: invocationForm,
    version: readPackageVersion(),
    workspaceCommands: renderWorkspaceCommands(evidence),
    workspaceInvocation:
      evidence.entryPoint === undefined
        ? undefined
        : {
            executable: evidence.executable,
            entryPoint: resolve(evidence.cwd, evidence.entryPoint),
          },
  };
  const [command, ...args] = argv.slice(2);
  try {
    if (command === "--version" || command === "-v") {
      ctx.stdout.write(`${ctx.version}\n`);
      return 0;
    }
    if (command === undefined || command === "--help" || command === "-h") {
      ctx.stdout.write(renderHelp(ctx));
      return 0;
    }
    checkVersionMismatch(ctx, invocation, command, options?.startSkillsUpdate);
    if (!["config", "doctor", "setup", "workspace", "dev"].includes(command)) {
      ctx.projectConfig = resolveProjectConfig(layoutOf(ctx));
    }
    const code = await dispatch(ctx, command, args);
    return code;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    ctx.stderr.write(`${error.message}\n`);
    return 1;
  }
}

// Under `doctor` and `setup`, a mismatch never blocks and an invalid settings file only warns.
function checkVersionMismatch(
  ctx: CommandContext,
  invocation: Invocation,
  command: string,
  startUpdate: SkillsUpdateStarter | undefined,
): void {
  const exempt = VERSION_EXEMPT_COMMANDS.includes(command);
  let message: string | undefined;
  try {
    message = checkPinnedVersion({
      packageName: "alignfirst",
      runningVersion: ctx.version,
      skills: [...COMMAND_SKILLS, "alignfirst"],
      invocation,
      home: ctx.home,
      cwd: ctx.cwd,
      env: ctx.env,
      startUpdate,
    });
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    if (!exempt) throw new CliError(`Error: ${error.message}`);
    ctx.stderr.write(`Warning: ${error.message}\n`);
    return;
  }
  if (message !== undefined && !exempt) throw new CliError(message);
}

function readPackageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as {
    version?: string;
  };
  if (pkg.version === undefined) throw new Error("alignfirst: package.json is missing 'version'");
  return pkg.version;
}

function renderHelp(ctx: CommandContext): string {
  return `alignfirst — protocols, work files and docs in one command.

Usage:
  ${ctx.form} guide [<protocol>]
  ${ctx.form} ticket [<id>] [--catchup]
  ${ctx.form} sync [--auto-archive | --no-auto-archive]
  ${ctx.form} plans <command>
  ${ctx.form} docmap [<arguments>]
  ${ctx.form} conventions
  ${ctx.form} context
  ${ctx.form} assistant-instructions
  ${ctx.form} setup
  ${ctx.form} setup guide [<topic>]
  ${ctx.form} setup init [options]
  ${ctx.form} setup instructions [--write] [--file <path>]
  ${ctx.form} companion register | unregister
  ${ctx.form} config [--json [<dir>...]]
  ${ctx.form} doctor
  ${ctx.form} workspace <command> [--json]
  ${ctx.form} dev [<command>]
  ${ctx.form} --help
  ${ctx.form} --version
`;
}

function dispatch(ctx: CommandContext, command: string, args: string[]): number | Promise<number> {
  switch (command) {
    case "workspace":
      return runWorkspaceCommand(ctx, args);
    case "dev":
      return runDevCommand(ctx, args);
    case "guide":
      return runGuide(ctx, args);
    case "ticket":
      return runTicket(ctx, args);
    case "sync":
      return runSync(ctx, args);
    case "plans":
      return runPlans(ctx, args);
    case "docmap":
      return runDocmap(ctx, args);
    case "conventions":
      return runConventions(ctx, args);
    case "context":
      return runContext(ctx, args);
    case "assistant-instructions":
      return runAssistantInstructions(ctx, args);
    case "developer-instructions":
      console.warn(
        "Warning: developer-instructions is deprecated; use assistant-instructions instead.",
      );
      return runAssistantInstructions(ctx, args);
    case "companion":
      return runCompanion(ctx, args);
    case "config":
      return runConfig(ctx, args);
    case "doctor":
      return runDoctor(ctx, args);
    case "setup":
      return runSetup(ctx, args);
    default:
      throw new CliError(`Error: unknown command "${command}".\n\n${renderHelp(ctx)}`);
  }
}
