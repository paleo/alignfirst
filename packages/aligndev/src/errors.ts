import { nodeVersionHint } from "./package-version.js";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

// A failed command's diagnostic, followed by the Node.js version hint when it applies.
export function renderFailure(error: unknown): string {
  return `${errorMessage(error)}\n${renderNodeVersionHint()}`;
}

// Empty on a supported Node.js.
export function renderNodeVersionHint(): string {
  const hint = nodeVersionHint();
  return hint === undefined ? "" : `${hint}\n`;
}
