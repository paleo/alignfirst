import { resolveAssistantHarness } from "./assistant/harness.js";
import {
  ASSISTANT_ID_VARIABLE,
  DELEGATED_AGENT_VARIABLE,
  DISPATCHER_VARIABLE,
} from "./assistant/harness-variables.js";
import { CliError, toCliError } from "./cli-error.js";

/**
 * Refuses the assistant's commands, `code`, `feedback`, `assistant guide`, `assistant new` and
 * `assistant resume`, to a delegated coding agent.
 */
export function assertNotDelegatedAgent(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (env[DELEGATED_AGENT_VARIABLE] !== "1") return;
  const reserved = reservedCommand(command, args);
  if (reserved === undefined) return;
  throw new CliError(
    `Error: this session is a coding agent launched by \`alignfirst code\`. \`alignfirst ${reserved}\` is reserved for the assistant.`,
  );
}

function reservedCommand(command: string, args: string[]): string | undefined {
  if (command === "code" || command === "feedback") return command;
  if (command === "assistant" && ["guide", "new", "resume"].includes(args[0]))
    return `assistant ${args[0]}`;
  return;
}

/**
 * Refuses `assistant new` and `assistant resume` to an assistant started without `--dispatcher`,
 * and under OpenClaw.
 */
export function assertMayStartAssistant(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (command !== "assistant" || !["new", "resume"].includes(args[0])) return;
  const assistantId = env[ASSISTANT_ID_VARIABLE];
  if (assistantId !== undefined && assistantId !== "" && env[DISPATCHER_VARIABLE] !== "1") {
    throw new CliError(
      "Error: this session is an assistant started without --dispatcher: only a dispatcher starts assistants.",
    );
  }
  if (callerHarness(env) === "openclaw") {
    throw new CliError(
      `Error: \`alignfirst assistant ${args[0]}\` is unavailable under OpenClaw. Delegate the work with \`alignfirst code\`.`,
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
