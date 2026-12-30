import {
  type CatalogModel,
  type CatalogOutput,
  type ModelCatalog,
  nonblankLines,
  runCatalogCommand,
  toCatalogModel,
} from "../model-catalog.js";
import { agy } from "./agy.js";

export const agyCatalog: ModelCatalog = {
  run: (context) => runCatalogCommand({ name: agy.executable, args: ["models"] }, context),
  isSignInRequired: isAgyCatalogSignInRequired,
  parse: parseAgyModelIds,
  toModels: splitAgyEfforts,
};

function isAgyCatalogSignInRequired(output: CatalogOutput): boolean {
  return (
    output.exitCode !== 0 &&
    output.stderr
      .split("\n")
      .some((line) => /^Error: (?:Please sign in\b|authentication required)/.test(line.trim()))
  );
}

function parseAgyModelIds(output: string): readonly string[] {
  return nonblankLines(output).map((line) => {
    const tab = line.indexOf("\t");
    const id = tab === -1 ? undefined : line.slice(0, tab).trim();
    if (id === undefined || id.length === 0) {
      throw new Error("Antigravity returned a malformed model line");
    }
    return id;
  });
}

// Antigravity lists one id per effort of a model. A pattern matches the id or its name without the
// effort, and both launch that name.
function splitAgyEfforts(ids: readonly string[]): readonly CatalogModel[] {
  return ids.flatMap((id) => {
    const effort = agy.efforts.find((level) => id.endsWith(`-${level}`));
    if (effort === undefined) return [toCatalogModel(id)];
    const selector = id.slice(0, -effort.length - 1);
    return [{ text: id, selector }, toCatalogModel(selector)];
  });
}
