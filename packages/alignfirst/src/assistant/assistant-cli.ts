import { CliError, toCliError } from "../cli-error.js";
import { runCode } from "../code/code-cli.js";
import { runAssistantContext } from "../commands/assistant-context.js";
import type { CommandContext } from "../context.js";
import { runAssistantGuide } from "./guide/guide-cli.js";
import { HARNESSES } from "./harness.js";
import {
  ALLOW_SUB_ASSISTANTS_VARIABLE,
  ASSISTANT_HARNESS_VARIABLE,
  ASSISTANT_ID_VARIABLE,
} from "./harness-variables.js";
import { runAssistantTree } from "./tree.js";

export function runAssistant(ctx: CommandContext, args: string[]): number | Promise<number> {
  const [command, ...rest] = args;
  try {
    if (["new", "resume", "status", "tree"].includes(command) && isHelpRequest(rest)) {
      ctx.stdout.write(assistantUsage(ctx));
      return 0;
    }
    switch (command) {
      case "guide":
        return runAssistantGuide(ctx, rest);
      case "context":
        return runAssistantContext(ctx, rest);
      case "new":
      case "resume":
      case "status":
        return runCode(ctx, args, "assistant");
      case "tree":
        return runAssistantTree(ctx, rest);
      case "--help":
      case "-h":
        ctx.stdout.write(assistantUsage(ctx));
        return 0;
      default:
        throw new CliError(`Unknown or missing assistant command.\n\n${assistantUsage(ctx)}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function isHelpRequest(args: string[]): boolean {
  return args.some((arg) => arg === "--help" || arg === "-h");
}

function assistantUsage(ctx: CommandContext): string {
  return `Usage:
  ${ctx.form} assistant guide [<runbook>] [--channel <slack|discord|app>] [--profile <name>]
  ${ctx.form} assistant context
  ${ctx.form} assistant new [--ticket <id>] (--message "..." | --message-file <path|->)
      [--allow-sub-assistants] [<run options>]
  ${ctx.form} assistant resume <sessionId> (--message "..." | --message-file <path|->)
      [<run options>]
  ${ctx.form} assistant status (<session-file> | --ticket <id> | --no-ticket | --meta <key>)
      [--result]
  ${ctx.form} assistant tree [--all] [--json]

guide prints the AlignFirst Assistant's playbook and runbooks. context prints the conventions, the
assistant settings and the assistant instructions of the project in the working directory.

new starts a sub-assistant: an AlignFirst Assistant that runs non-interactively and reports in its
final message. resume continues one with a new message. Both run in the foreground until the
sub-assistant ends: launch them in the harness's background facility, with --quiet and a unique
--meta, as for \`${ctx.form} code\`. status reads the durable record of an assistant run, as
\`${ctx.form} code status\` does for an agent run. tree shows the sub-assistants this session
started, with their agents, watches and approximate memory; --all shows those of every session of
the machine. The tree counts what the CLI launched: a harness's native subagents and background
commands are invisible to it.

Run options (new, resume), with their meaning in \`${ctx.form} code\`: --profile <name>,
--model <model>, --effort <level>, --quiet, --meta "...". --allow-sub-assistants lets the
sub-assistant start sub-assistants of its own; resume keeps the permission and the identity of the
session.

The sub-assistant runs under --profile, else its caller's own profile (without following its
defaultAgentProfile), else the built-ins of the caller's harness. Supported harnesses: claude, pi
and agy. A pi sub-assistant requires @alignfirst/pi-jobs in the Pi installation. codex is refused:
\`codex exec\` exits when its turn ends, which kills the background runs a sub-assistant depends on.

The sub-assistant's environment carries ${ASSISTANT_ID_VARIABLE}, its identity, and
${ALLOW_SUB_ASSISTANTS_VARIABLE}=1 with --allow-sub-assistants. new and resume are refused to a
coding agent launched by \`${ctx.form} code\`, to a sub-assistant without the permission, and under
OpenClaw.

The assistant's harness (${HARNESSES.join(", ")}) is ${ASSISTANT_HARNESS_VARIABLE} when set, else the
detected coding agent, else openclaw under OPENCLAW_SHELL=exec. It selects the playbook.

Settings (optional): ~/.alignfirst/settings.json. Each of code.profiles names a harness and its
native configuration; disabled: true hides one. The assistant's profile delegates to its
defaultAgentProfile; code.fallbackProfile serves an assistant without a profile or built-in
defaults. See \`${ctx.form} code --help\` for the selection order.

Global assistant instructions (optional): ~/.alignfirst/ASSISTANTS.md. \`${ctx.form} assistant guide\`
prints them at the end of the dispatcher.
`;
}
