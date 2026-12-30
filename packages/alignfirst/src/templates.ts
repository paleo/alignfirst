import { readFileSync } from "node:fs";

import { isNodeError } from "./errors.js";

// Templates are read at runtime, so edits to a mounted checkout apply without a rebuild.
export function readTemplate(relativePath: string): string {
  return readFileSync(new URL(`../templates/${relativePath}`, import.meta.url), "utf-8");
}

export function readOptionalTemplate(relativePath: string): string | undefined {
  try {
    return readTemplate(relativePath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw error;
  }
}
