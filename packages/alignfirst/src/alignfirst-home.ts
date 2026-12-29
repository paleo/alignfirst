import { canonicalPath } from "@alignfirst/workspace/git";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";

import { CliError } from "./cli-error.js";

export const ALIGNFIRST_HOME_VARIABLE = "ALIGNFIRST_HOME";

/**
 * The directory of the settings, the assistant store, the watches, the companions and the other
 * state files. The install store lies outside it: it stays below the default home.
 */
export interface AlignfirstHome {
  /** Absolute. */
  path: string;
  /** `ALIGNFIRST_HOME` names another directory than the default home. */
  fromVariable: boolean;
}

export function resolveAlignfirstHome(env: NodeJS.ProcessEnv, home: string): AlignfirstHome {
  const byDefault = { path: defaultAlignfirstHome(home), fromVariable: false };
  const value = env[ALIGNFIRST_HOME_VARIABLE];
  if (value === undefined || value === "") return byDefault;
  if (!isAbsolute(value))
    throw new CliError(`Error: ${ALIGNFIRST_HOME_VARIABLE} must be an absolute path.`);
  // The path in use is the compared one: `resolve` would drop a `..` without following the link before it.
  const path = canonicalPath(value);
  return path === canonicalPath(byDefault.path) ? byDefault : { path, fromVariable: true };
}

/** Names the AlignFirst home in a help text, a guide or a message. */
export function alignfirstHomeLabel({ path, fromVariable }: AlignfirstHome): string {
  return fromVariable ? path : "~/.alignfirst";
}

/** `<home>/.alignfirst`: the default home, and the parent of the install store. */
export function defaultAlignfirstHome(home: string): string {
  return join(home, ".alignfirst");
}

/** The account home, or undefined when the OS records no home for the account. */
export function accountAlignfirstHome(): string | undefined {
  try {
    const { homedir } = userInfo();
    return homedir === "" ? undefined : defaultAlignfirstHome(homedir);
  } catch {
    return;
  }
}
