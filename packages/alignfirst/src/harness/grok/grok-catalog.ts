import {
  type CatalogOutput,
  type ModelCatalog,
  nonblankLines,
  runCatalogCommand,
} from "../model-catalog.js";
import { grok } from "./grok.js";

export const grokCatalog: ModelCatalog = {
  run: (context) => runCatalogCommand({ name: grok.executable, args: ["models"] }, context),
  isSignInRequired: isGrokCatalogSignInRequired,
  parse: parseGrokModelIds,
};

function isGrokCatalogSignInRequired(output: CatalogOutput): boolean {
  return [output.stdout, output.stderr].some((stream) =>
    nonblankLines(stream).some((line) => line.trim() === "You are not authenticated."),
  );
}

function parseGrokModelIds(stdout: string): readonly string[] {
  const lines = nonblankLines(stdout);
  const header = lines.findIndex((line) => line.trim() === "Available models:");
  if (header === -1 || header === lines.length - 1) {
    throw new Error("Grok Build returned no model list.");
  }
  return lines.slice(header + 1).map((line) => {
    const match = /^[*-]\s+([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s+\(default\))?$/.exec(line.trim());
    if (match === null) throw new Error("Grok Build returned a malformed model line.");
    return match[1];
  });
}
