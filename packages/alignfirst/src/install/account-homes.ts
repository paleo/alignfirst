import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { type AlignfirstHome, defaultAlignfirstHome } from "../alignfirst-home.js";
import { writeFileAtomically } from "../atomic-write.js";
import type { CommandContext } from "../context.js";
import { peekReleaseSettings, settingsFilePath } from "../settings.js";
import { type Store, storeOf } from "./store.js";

type AccountContext = Pick<CommandContext, "home" | "alignfirstHome">;

/** A `cliVersion` in the settings of an AlignFirst home. */
export interface AccountPin {
  version: string;
  /** The settings file that holds it. */
  path: string;
}

/** The pins of every AlignFirst home of the account, the one in use first. */
export function accountPins(ctx: AccountContext): AccountPin[] {
  return accountHomes(ctx).flatMap((home) => {
    const { cliVersion } = peekReleaseSettings(home);
    return cliVersion === undefined ? [] : [{ version: cliVersion, path: settingsFilePath(home) }];
  });
}

/**
 * The AlignFirst homes that share the install store and the managed skills: the one in use, the
 * default one, then those that the store records.
 */
export function accountHomes({ home, alignfirstHome }: AccountContext): AlignfirstHome[] {
  const others = [
    { path: defaultAlignfirstHome(home), fromVariable: false },
    ...readRecordedHomes(storeOf(home)).map((path) => ({ path, fromVariable: true })),
  ];
  return [alignfirstHome, ...others.filter(({ path }) => path !== alignfirstHome.path)];
}

/**
 * Records an AlignFirst home that `ALIGNFIRST_HOME` names, and drops the deleted ones. A failed or
 * lost write is made again by the next call under that home.
 */
export function recordAccountHome(store: Store, { path, fromVariable }: AlignfirstHome): void {
  if (!fromVariable) return;
  const recorded = readRecordedHomes(store);
  if (recorded.includes(path)) return;
  const homes = [...recorded.filter((home) => existsSync(home)), path];
  try {
    writeFileAtomically(store.alignfirstHomes, `${JSON.stringify(homes, undefined, 2)}\n`);
  } catch {
    // A read-only home.
  }
}

function readRecordedHomes(store: Store): string[] {
  try {
    const value: unknown = JSON.parse(readFileSync(store.alignfirstHomes, "utf8"));
    return Array.isArray(value) ? value.filter(isAbsolutePath) : [];
  } catch {
    return [];
  }
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === "string" && isAbsolute(value);
}
