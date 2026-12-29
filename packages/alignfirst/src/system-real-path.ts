import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import { isNodeError } from "./errors.js";

/**
 * The path that the operating system opens for the absolute `path`: the real path of its deepest
 * existing part, then the rest.
 *
 * Most supported Node versions drop a `..` in `realpathSync` without following the link before it,
 * in the path and in the targets of its links. Only the native variant follows it on all of them.
 */
export function systemRealPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (!isNodeError(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw error;
    const parent = dirname(path);
    return parent === path ? path : resolve(systemRealPath(parent), basename(path));
  }
}
