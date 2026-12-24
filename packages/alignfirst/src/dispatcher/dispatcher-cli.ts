import { parseArgs } from "node:util";

import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { readMessageInput } from "../message-input.js";
import { parseBareCommandArgs, parseCommandArgs } from "../parse-args.js";
import { showStats } from "./stats.js";
import { sendMessage, showStatus } from "./status.js";

export async function runDispatcher(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const usage = dispatcherUsage(ctx.form);
  try {
    switch (command) {
      case "status":
        return await readCommand(ctx, rest, usage, showStatus);
      case "send":
        return await sendCommand(ctx, rest, usage);
      case "stats":
        return await readCommand(ctx, rest, usage, showStats);
      case "--help":
      case "-h":
        parseBareCommandArgs(ctx, args, usage);
        return 0;
      default:
        throw new CliError(`Unknown or missing dispatcher command.\n\n${usage}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function dispatcherUsage(form: string): string {
  return `Usage:
  ${form} dispatcher status [--json]
  ${form} dispatcher send (--message "..." | --message-file <path|->)
  ${form} dispatcher stats [--json]

A dispatcher hands tickets to assistants and tracks them. Each command applies to the dispatcher of
the main worktree of the working directory.

status prints whether the dispatcher runs, its session, its tickets, its queued and running
assistants, its pending events, and the messages it received since its request.
send queues a message for the next turn of the dispatcher.
stats prints the tickets, the turns and the resumes of each dispatcher session.

A terminal, a cron, an interactive session and OpenClaw may run every command. A dispatcher session
gets status and stats. An assistant on a ticket and a coding agent launched by \`${form} code\` get
none.
`;
}

async function readCommand(
  ctx: CommandContext,
  args: string[],
  usage: string,
  show: (ctx: CommandContext, json: boolean) => Promise<void>,
): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) ctx.stdout.write(usage);
  else await show(ctx, values.json);
  return 0;
}

async function sendCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        message: { type: "string", short: "m" },
        "message-file": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const message = readMessageInput(ctx.cwd, values.message, values["message-file"]);
  if (message === undefined) throw new CliError("Error: --message or --message-file is required.");
  if (message.trim() === "") throw new CliError("Error: the message is blank.");
  await sendMessage(ctx, message);
  return 0;
}
