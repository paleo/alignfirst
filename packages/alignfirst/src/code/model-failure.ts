import { CatalogDiagnosticError, ModelSignInRequiredError } from "../harness/model-catalog.js";
import type { CodeConfig } from "./code-config.js";
import { renderAuthenticationFailure } from "./login.js";
import { modelPatternRemedy } from "./models.js";
import { nativeContext } from "./native-context.js";

export interface ModelFailure {
  message: string;
  authRequired: boolean;
}

// A catalog that requires sign-in takes the login handoff of a native authentication failure,
// without the catalog's output. Other failures name the selector, never the resolver's own message.
export function describeModelFailure(
  code: CodeConfig,
  cwd: string,
  selector: string | undefined,
  error: unknown,
): ModelFailure {
  if (error instanceof ModelSignInRequiredError) {
    return { message: renderAuthenticationFailure(code, cwd).instructions, authRequired: true };
  }
  return { message: modelResolutionError(code, selector, error), authRequired: false };
}

function modelResolutionError(
  code: CodeConfig,
  selector: string | undefined,
  error: unknown,
): string {
  if (error instanceof CatalogDiagnosticError) return `${error.message} ${nativeContext(code)}.`;
  const remedy = modelPatternRemedy(code.harness, selector);
  if (remedy !== undefined) {
    const pattern = JSON.stringify(selector);
    return `Could not resolve the model pattern ${pattern} of ${nativeContext(code)}. ${remedy}`;
  }
  return (
    `Could not resolve the ${code.harness} model; check --model, profile.models/modelAliases ` +
    `and the agent installation. ${nativeContext(code)}.`
  );
}
