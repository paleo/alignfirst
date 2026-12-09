import { errorMessage } from "./errors.js";

export class CliError extends Error {}

/** `main` reports a `CliError` with exit code 1; any other error becomes one. */
export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError(errorMessage(error));
}

/** `toCliError`, with a message that starts with `Error:`. */
export function toPrefixedCliError(error: unknown): CliError {
  const cliError = toCliError(error);
  if (cliError.message.startsWith("Error:")) return cliError;
  return new CliError(`Error: ${cliError.message}`);
}
