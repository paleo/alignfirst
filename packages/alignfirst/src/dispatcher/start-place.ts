import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AlignfirstHome } from "../alignfirst-home.js";
import {
  type DispatcherSettings,
  resolveDispatcherSettings,
} from "../assistant/dispatcher-settings.js";
import { dispatcherSessionId } from "../caller-identity.js";
import { CliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { findMainWorktree } from "../git.js";
import { liveLockHolder } from "../pid-lock.js";
import { resolveProjectConfig } from "../project-config.js";
import { resolveProjectLayout } from "../project-layout.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import { type DispatcherRow, findDispatcher, readDispatcher } from "./dispatcher-store.js";

/** START_PATH: the main worktree of the working directory, which identifies its dispatcher. */
export function requireStartPath(cwd: string): string {
  const startPath = findMainWorktree(cwd);
  if (startPath !== undefined) return startPath;
  throw new CliError(
    "Error: a dispatcher belongs to the main worktree of a Git repository, and this directory has none.",
  );
}

/** The dispatcher whose session calls the CLI, else the one of the working directory. */
export function requireDispatcher(ctx: CommandContext, database: SqliteDatabase): DispatcherRow {
  const sessionDispatcherId = dispatcherSessionId(ctx.env);
  if (sessionDispatcherId !== undefined) {
    const own = readDispatcher(database, sessionDispatcherId);
    if (own !== undefined) return own;
    throw new CliError(`Error: the assistant store holds no dispatcher ${sessionDispatcherId}.`);
  }
  const startPath = requireStartPath(ctx.cwd);
  const dispatcher = findDispatcher(database, startPath);
  if (dispatcher !== undefined) return dispatcher;
  throw new CliError(
    `Error: no dispatcher ever ran in ${startPath}. Start one with \`${ctx.form} dispatcher run\`.`,
  );
}

/** The dispatcher settings of START_PATH, wherever the command runs. */
export function startPlaceSettings(ctx: CommandContext, startPath: string): DispatcherSettings {
  const layout = resolveProjectLayout(startPath, ctx);
  const settings = resolveDispatcherSettings(resolveProjectConfig(layout)?.config);
  if (settings !== undefined) return settings;
  throw new CliError(
    `Error: no dispatcher section in the configuration of ${startPath}. A dispatcher needs a ` +
      "`dispatcher` section in the `alignfirst.json` of the project where it starts. " +
      `Run \`${ctx.form} setup guide assistant-project\`.`,
  );
}

/** The pid of the supervisor that runs the dispatcher; undefined when none does. */
export function supervisorPid(
  alignfirstHome: AlignfirstHome,
  dispatcherId: string,
): number | undefined {
  return liveLockHolder(dispatcherLockPath(alignfirstHome, dispatcherId))?.pid;
}

/** The path of the supervisor's lock. Its parent directory exists on return. */
export function dispatcherLockPath(alignfirstHome: AlignfirstHome, dispatcherId: string): string {
  const path = join(alignfirstHome.path, "dispatchers", dispatcherId);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}
