import { resolveAssistantHarness } from "./assistant/harness.js";
import {
  ALLOW_SUB_ASSISTANTS_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  DELEGATED_AGENT_VARIABLE,
} from "./assistant/harness-variables.js";
import { CliError, toCliError } from "./cli-error.js";

/**
 * Refuses the assistant's commands, `code`, `assistant guide`, `assistant new` and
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
  if (command === "code") return "code";
  if (command === "assistant" && ["guide", "new", "resume"].includes(args[0]))
    return `assistant ${args[0]}`;
  return;
}

/**
 * Refuses `assistant new` and `assistant resume` to a sub-assistant without the permission to
 * start sub-assistants, and under OpenClaw.
 */
export function assertMayStartSubAssistant(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (command !== "assistant" || !["new", "resume"].includes(args[0])) return;
  const reserved = `alignfirst assistant ${args[0]}`;
  const assistantId = env[ASSISTANT_ID_VARIABLE];
  if (
    assistantId !== undefined &&
    assistantId !== "" &&
    env[ALLOW_SUB_ASSISTANTS_VARIABLE] !== "1"
  ) {
    throw new CliError(
      `Error: this session is a sub-assistant started without --allow-sub-assistants. \`${reserved}\` is refused: it may not start sub-assistants.`,
    );
  }
  if (callerHarness(env) === "openclaw") {
    throw new CliError(
      `Error: \`${reserved}\` is unavailable under OpenClaw. Delegate the work with \`alignfirst code\`.`,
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
