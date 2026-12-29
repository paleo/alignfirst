import { resolveAssistantHarness } from "./assistant/harness.js";
import { ASSISTANT_ID_VARIABLE, DELEGATED_AGENT_VARIABLE } from "./assistant/harness-variables.js";
import { dispatcherSessionId } from "./caller-identity.js";
import { CliError, toCliError } from "./cli-error.js";

const DISPATCHER_READ_COMMANDS = ["status", "stats", "logs"];
// They act on a dispatcher that runs already, so an OpenClaw session may use them.
const DISPATCHER_CONTROL_COMMANDS = ["stop", "send"];

/**
 * Refuses the assistant's commands, `code`, `feedback`, `dispatcher`, `assistant guide`,
 * `assistant new`, `assistant resume` and `assistant awareness`, to a delegated coding agent.
 */
export function assertNotDelegatedAgent(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (env[DELEGATED_AGENT_VARIABLE] !== "1") return;
  const reserved = reservedCommand(command, args);
  if (reserved === undefined) return;
  const alternative =
    reserved === "assistant awareness"
      ? " A coding agent reads its messages with `alignfirst message check`."
      : "";
  throw new CliError(
    `Error: this session is a coding agent launched by \`alignfirst code\`. \`alignfirst ${reserved}\` is reserved for the assistant.${alternative}`,
  );
}

function reservedCommand(command: string, args: string[]): string | undefined {
  if (["code", "feedback", "dispatcher"].includes(command)) return command;
  if (command === "assistant" && ["guide", "new", "resume", "awareness"].includes(args[0]))
    return `assistant ${args[0]}`;
  return;
}

/**
 * Refuses `assistant new` and `assistant resume` to a non-interactive assistant on a ticket, and
 * under OpenClaw.
 */
export function assertMayStartAssistant(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (command !== "assistant" || !["new", "resume"].includes(args[0])) return;
  if (isTicketAssistant(env)) {
    throw new CliError(
      "Error: this session is a non-interactive assistant on a ticket: it starts no assistant.",
    );
  }
  if (callerHarness(env) === "openclaw") {
    throw new CliError(
      `Error: \`alignfirst assistant ${args[0]}\` is unavailable under OpenClaw. Delegate the work with \`alignfirst code\`.`,
    );
  }
}

function isTicketAssistant(env: NodeJS.ProcessEnv): boolean {
  const assistantId = env[ASSISTANT_ID_VARIABLE];
  return assistantId !== undefined && assistantId !== "" && dispatcherSessionId(env) === undefined;
}

/**
 * Refuses the `dispatcher` group to an assistant on a ticket. A dispatcher session gets the read
 * commands only, and OpenClaw every command but those that start a dispatcher. A command that this
 * guard does not name follows `run`. `assertNotDelegatedAgent` guards the delegated agents.
 */
export function assertMayUseDispatcher(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  const subcommand = args[0];
  if (command !== "dispatcher" || subcommand === undefined) return;
  if (isTicketAssistant(env)) {
    throw new CliError(
      "Error: this session is an assistant on a ticket: it has no access to `alignfirst dispatcher`.",
    );
  }
  if (DISPATCHER_READ_COMMANDS.includes(subcommand)) return;
  if (dispatcherSessionId(env) !== undefined) {
    throw new CliError(
      `Error: this session is a dispatcher: \`alignfirst dispatcher ${subcommand}\` is reserved for ` +
        "the user. A dispatcher session gets `status`, `stats` and `logs`.",
    );
  }
  if (DISPATCHER_CONTROL_COMMANDS.includes(subcommand)) return;
  if (callerHarness(env) === "openclaw") {
    throw new CliError(
      `Error: \`alignfirst dispatcher ${subcommand}\` is unavailable under OpenClaw. Delegate the work with \`alignfirst code\`.`,
    );
  }
}

function callerHarness(env: NodeJS.ProcessEnv): string | undefined {
  try {
    return resolveAssistantHarness(env).harness;
  } catch (error) {
    throw toCliError(error);
  }
}
