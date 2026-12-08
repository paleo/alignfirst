import {
  invocationCommand,
  packageCommand,
  readLaunchEvidence,
  resolveInvocation,
} from "@alignfirst/docmap/invocation";
import { RESPAWN_VARIABLE, renderWorkspaceCommands } from "@alignfirst/workspace";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runAssistant } from "./assistant/assistant-cli.js";
import { CliError } from "./cli-error.js";
import { assertPinnedVersion } from "./cli-pin.js";
import { runCode } from "./code/code-cli.js";
import { runAssistantContext } from "./commands/assistant-context.js";
import { runCompanion } from "./commands/companion.js";
import { runConfig } from "./commands/config.js";
import { runContext } from "./commands/context.js";
import { runConventions } from "./commands/conventions.js";
import { runDoctor } from "./commands/doctor.js";
import { runDocmap } from "./commands/docmap.js";
import { runGuide } from "./commands/guide.js";
import { runInstall } from "./commands/install.js";
import { runPlans } from "./commands/plans.js";
import { runSetup } from "./commands/setup.js";
import { runSync } from "./commands/sync.js";
import { runDevCommand, runWorkspaceCommand } from "./commands/workspace.js";
import { runTicket } from "./commands/ticket.js";
import { runUninstall } from "./commands/uninstall.js";
import { runUpdate } from "./commands/update.js";
import type { CommandContext, MainOptions } from "./context.js";
import { assertNotDelegatedAgent } from "./delegated-agent.js";
import { runResolvedRelease, STORE_COMMANDS } from "./install/release-resolution.js";
import { readPackageVersion } from "./package-version.js";
import { runProject } from "./project/project-cli.js";
import { resolveProjectConfig } from "./project-config.js";
import { layoutOf } from "./project-layout.js";
import { assertSettingsFilesValid } from "./settings.js";

// They stay available under any version, to diagnose and repair a pin, or manage the store.
const PIN_EXEMPT_COMMANDS = ["config", "doctor", "setup", ...STORE_COMMANDS];

// Read-only, they diagnose an invalid settings file, or watch the running agents during its repair;
// any other command refuses to run on it. The help of every command is exempt too.
const SETTINGS_EXEMPT_COMMANDS = ["config", "doctor"];
const SETTINGS_EXEMPT_SUBCOMMANDS = new Map<string, (string | undefined)[]>([
  ["setup", [undefined, "guide"]],
  ["code", ["status"]],
]);

// Workspace and dev subcommands prepare a worktree before its dependencies are installed, or stop
// the services of another worktree: workspace setup and cross-worktree stops launch them with the
// caller's CLI. `code status` reads durable records and stays available while a pin is repaired.
const PIN_EXEMPT_SUBCOMMANDS = new Map([
  ["workspace", ["setup", "wait", "__finalize"]],
  ["dev", ["setup", "down"]],
  ["code", ["status"]],
]);

// The workspace kernel respawns them for its internal steps. Only they honor the respawn marker.
const RESPAWNED_COMMANDS: (string | undefined)[] = ["workspace", "dev"];

// They resolve the project configuration where they need it, or work without a project.
const LAZY_CONFIG_COMMANDS = [
  "config",
  "doctor",
  "setup",
  "workspace",
  "dev",
  "assistant",
  "code",
  "project",
  ...STORE_COMMANDS,
];

/** The package root of the running release. */
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Returns the exit code. Its signature is a contract between releases, as `MainOptions` is. */
export async function main(options?: MainOptions): Promise<number> {
  const argv = options?.argv ?? process.argv;
  const { env, respawnMarker } = takeRespawnMarker(options?.env);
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
  const runnerForm = packageCommand(invocation, invocation.target, invocation.target.packageName);
  const ctx: CommandContext = {
    cwd: options?.cwd ?? process.cwd(),
    env,
    home: options?.home ?? env.HOME ?? env.USERPROFILE ?? homedir(),
    stdout: options?.stdout ?? process.stdout,
    stderr: options?.stderr ?? process.stderr,
    form: invocationForm.withArgs,
    runnerForm: runnerForm.base,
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
    codeOverrides: options?.codeOverrides,
  };
  const [command, ...args] = argv.slice(2);
  const respawned = respawnMarker && RESPAWNED_COMMANDS.includes(command);
  try {
    if (command === undefined || !STORE_COMMANDS.includes(command)) {
      const code = await runResolvedRelease({
        ctx,
        argv,
        evidence,
        packageRoot: PACKAGE_ROOT,
        command,
        respawned,
        isPinExempt: isPinExemptCall(command, args),
      });
      if (code !== undefined) return code;
    }
    if (command === "--version" || command === "-v") {
      ctx.stdout.write(`${ctx.version}\n`);
      return 0;
    }
    if (command === undefined || command === "--help" || command === "-h") {
      ctx.stdout.write(renderHelp(ctx));
      return 0;
    }
    assertNotDelegatedAgent(env, command, args);
    if (!isSettingsExempt(command, args)) assertSettingsFilesValid(ctx);
    // A respawn runs in the parent's release, which passed its own pin check.
    if (!respawned && !isPinExempt(command, args)) assertPinnedVersion(ctx);
    if (!LAZY_CONFIG_COMMANDS.includes(command)) {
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

/** The marker of a workspace respawn reaches no process that this call starts. */
function takeRespawnMarker(optionsEnv: NodeJS.ProcessEnv | undefined): {
  env: NodeJS.ProcessEnv;
  respawnMarker: boolean;
} {
  const env = optionsEnv ?? process.env;
  const respawnMarker = env[RESPAWN_VARIABLE] === "1";
  if (optionsEnv === undefined) {
    delete process.env[RESPAWN_VARIABLE];
    return { env, respawnMarker };
  }
  const { [RESPAWN_VARIABLE]: _, ...rest } = optionsEnv;
  return { env: rest, respawnMarker };
}

function isSettingsExempt(command: string, args: string[]): boolean {
  if (SETTINGS_EXEMPT_COMMANDS.includes(command) || isHelpRequest(args)) return true;
  return SETTINGS_EXEMPT_SUBCOMMANDS.get(command)?.includes(args[0]) === true;
}

/** `--help` or `-h` before a `--` terminator: every command parses it as its help. */
function isHelpRequest(args: string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === "--help" || arg === "-h");
}

/** No command, the version, the help, or a pin-exempt command. */
function isPinExemptCall(command: string | undefined, args: string[]): boolean {
  if (command === undefined || ["--version", "-v", "--help", "-h"].includes(command)) return true;
  return isPinExempt(command, args);
}

function isPinExempt(command: string, args: string[]): boolean {
  if (PIN_EXEMPT_COMMANDS.includes(command)) return true;
  // `workspace` accepts `--json` at any position.
  const subcommand = args.find((arg) => arg !== "--json");
  return (
    subcommand !== undefined && PIN_EXEMPT_SUBCOMMANDS.get(command)?.includes(subcommand) === true
  );
}

function renderHelp(ctx: CommandContext): string {
  return `alignfirst — protocols, work files, docs and the AlignFirst Assistant in one command.

Coding agent:
  ${ctx.form} context
  ${ctx.form} guide [<protocol>]
  ${ctx.form} ticket [<id>] [--catchup]
  ${ctx.form} sync [--auto-archive | --no-auto-archive]
  ${ctx.form} docmap [<arguments>]
  ${ctx.form} conventions
  ${ctx.form} workspace <command> [--json]
  ${ctx.form} dev [<command>]
  ${ctx.form} plans <command>

Assistant:
  ${ctx.form} assistant guide [<runbook>] [--channel <surface>] [--profile <name>]
  ${ctx.form} assistant context
  ${ctx.form} code <command> [<options>]
  ${ctx.form} project <command> [<options>]

Setup:
  ${ctx.form} setup
  ${ctx.form} setup guide [<topic>]
  ${ctx.form} setup init [options]
  ${ctx.form} setup instructions [--write] [--file <path>]
  ${ctx.form} companion register | unregister
  ${ctx.form} config [--json [<dir>...]]
  ${ctx.form} doctor

Install:
  ${ctx.runnerForm} install [<version>] [--no-link]
  ${ctx.form} update
  ${ctx.form} uninstall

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
    case "assistant":
      return runAssistant(ctx, args);
    case "code":
      return runCode(ctx, args);
    case "project":
      return runProject(ctx, args);
    case "assistant-instructions":
      return runAssistantContext(ctx, args);
    case "developer-instructions":
      console.warn("Warning: developer-instructions is deprecated; use assistant context instead.");
      return runAssistantContext(ctx, args);
    case "companion":
      return runCompanion(ctx, args);
    case "config":
      return runConfig(ctx, args);
    case "doctor":
      return runDoctor(ctx, args);
    case "setup":
      return runSetup(ctx, args);
    case "install":
      return runInstall(ctx, args);
    case "update":
      return runUpdate(ctx, args);
    case "uninstall":
      return runUninstall(ctx, args);
    default:
      throw new CliError(`Error: unknown command "${command}".\n\n${renderHelp(ctx)}`);
  }
}
