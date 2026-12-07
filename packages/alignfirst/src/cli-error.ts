import { errorMessage } from "./errors.js";

export class CliError extends Error {}

/** `main` reports a `CliError` with exit code 1; any other error becomes one. */
export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError(errorMessage(error));
}
