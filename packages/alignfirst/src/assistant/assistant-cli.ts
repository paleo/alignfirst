import { CliError, toCliError } from "../cli-error.js";
import { runAssistantContext } from "../commands/assistant-context.js";
import type { CommandContext } from "../context.js";
import { runAssistantGuide } from "./guide/guide-cli.js";
import { HARNESSES } from "./harness.js";
import { ASSISTANT_HARNESS_VARIABLE } from "./harness-variables.js";

export function runAssistant(ctx: CommandContext, args: string[]): number {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case "guide":
        return runAssistantGuide(ctx, rest);
      case "context":
        return runAssistantContext(ctx, rest);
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

function assistantUsage(ctx: CommandContext): string {
  return `Usage:
  ${ctx.form} assistant guide [<runbook>] [--channel <slack|discord|app>] [--profile <name>]
  ${ctx.form} assistant context

guide prints the AlignFirst Assistant's playbook and runbooks. context prints the conventions and
the assistant instructions of the project in the working directory.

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
