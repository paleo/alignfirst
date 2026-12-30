import { isRecord } from "../../json-value.js";
import { type ModelCatalog, runCatalogCommand } from "../model-catalog.js";
import { codex } from "./codex.js";

export const codexCatalog: ModelCatalog = {
  run: (context) =>
    runCatalogCommand({ name: codex.executable, args: ["debug", "models", "--bundled"] }, context),
  isSignInRequired: () => false,
  parse: parseBundledModelSlugs,
};

function parseBundledModelSlugs(output: string): readonly string[] {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error("Codex returned malformed JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.models)) {
    throw new Error("Codex returned an unexpected model catalog shape");
  }
  const slugs: string[] = [];
  for (const model of value.models) {
    if (!isRecord(model) || typeof model.slug !== "string") {
      throw new Error("Codex returned an unexpected model catalog shape");
    }
    slugs.push(model.slug);
  }
  return slugs;
}
