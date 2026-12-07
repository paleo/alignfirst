import { CliError } from "./cli-error.js";

// Set to `1` in the environment of a coding agent that `alignfirst code` launches.
export const ALIGNFIRST_DELEGATED_AGENT = "ALIGNFIRST_DELEGATED_AGENT";

/** Refuses the assistant's commands, `code` and `assistant guide`, to a delegated coding agent. */
export function assertNotDelegatedAgent(
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
): void {
  if (env[ALIGNFIRST_DELEGATED_AGENT] !== "1") return;
  const reserved = reservedCommand(command, args);
  if (reserved === undefined) return;
  throw new CliError(
    `Error: this session is a coding agent launched by \`alignfirst code\`. \`alignfirst ${reserved}\` is reserved for the assistant.`,
  );
}

function reservedCommand(command: string, args: string[]): string | undefined {
  if (command === "code") return "code";
  if (command === "assistant" && args[0] === "guide") return "assistant guide";
  return;
}
