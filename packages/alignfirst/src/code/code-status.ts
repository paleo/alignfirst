import { existsSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { displayPath } from "../format.js";
import { SESSION_DIR_NAMES, SESSIONS_DIR } from "../plans/session-dirs.js";
import type { StatusTarget } from "./code-args.js";
import {
  type CodeContext,
  describeRole,
  readReport,
  type SessionTree,
  sessionTreeOf,
} from "./code-context.js";
import { type RunRole, roleGroup } from "./run-role.js";
import {
  currentSessionPath,
  findNewestSessionFile,
  listSessionRecords,
  reconcileSessionFile,
  RESULT_MARKER,
  type SessionFrontmatter,
  sessionDirsOf,
} from "./session-file.js";

export function showStatus(ctx: CodeContext, target: StatusTarget, includeResult: boolean): number {
  const tree = sessionTreeOf(readReport(ctx), ctx);
  const completion = reconcileSessionFile(
    resolveStatusTargetSessionFile(tree, target, ctx.role),
    tree.machineId,
  );
  const { role } = completion.frontmatter;
  if (role !== ctx.role) {
    throw new Error(
      `Error: ${displayPath(tree.cwd, completion.path)} records ${describeRole(role)}; read it ` +
        `with \`alignfirst ${roleGroup(role)} status\`.`,
    );
  }
  ctx.stdout.write(renderSessionStatus(tree.cwd, completion.path, completion.frontmatter));
  if (
    includeResult &&
    completion.frontmatter.status !== "running" &&
    completion.result !== undefined
  ) {
    ctx.stdout.write(`${RESULT_MARKER}\n${completion.result}\n`);
  }
  return 0;
}

// A scope or key selects among the runs of the role.
function resolveStatusTargetSessionFile(
  tree: SessionTree,
  target: StatusTarget,
  role: RunRole,
): string {
  if (target.kind === "file") return resolveStatusSessionFile(tree, target.sessionFile);
  if (target.kind === "meta") return resolveMetaSessionFile(tree, target.meta, role);
  const parent = join(tree.sessionsDir, ...(target.kind === "ticket" ? [target.ticket] : []));
  const sessionFilePath = findNewestSessionFile(sessionDirsOf(parent), role);
  if (sessionFilePath === undefined) {
    const dir = join(parent, SESSIONS_DIR);
    throw new Error(
      `Error: no session file of ${describeRole(role)} under ${displayPath(tree.cwd, dir)}/.`,
    );
  }
  return resolveStatusSessionFile(tree, sessionFilePath);
}

// A run tagged with `--meta <key>` is found by that key alone: the session tree is shared across
// worktrees, so its newest run may belong to another thread.
function resolveMetaSessionFile(tree: SessionTree, meta: string, role: RunRole): string {
  const matches = listSessionRecords(tree.sessionsDir, tree.machineId).filter(
    ({ frontmatter }) => frontmatter.meta === meta && frontmatter.role === role,
  );
  if (matches.length === 0)
    throw new Error(`Error: no session file of ${describeRole(role)} with meta "${meta}".`);
  const newest = matches.reduce((a, b) =>
    a.frontmatter.startedAt >= b.frontmatter.startedAt ? a : b,
  );
  return resolveStatusSessionFile(tree, newest.path);
}

// A caller may retain the `.running.md` path of a run that has ended since: it resolves to the
// completed file.
function resolveStatusSessionFile(tree: SessionTree, input: string): string {
  const requestedPath = resolve(tree.cwd, input);
  const sessionsDir = displayPath(tree.cwd, tree.sessionsDir);
  if (!isSessionFilePath(tree.sessionsDir, requestedPath)) {
    throw new Error(
      `Error: status requires a session file under ${sessionsDir}/${SESSIONS_DIR}/ or ` +
        `${sessionsDir}/<ticket>/${SESSIONS_DIR}/.`,
    );
  }
  const sessionFilePath = currentSessionPath(requestedPath);
  if (!existsSync(sessionFilePath)) {
    throw new Error(`Error: session file not found: ${displayPath(tree.cwd, requestedPath)}`);
  }
  if (!isSessionFilePath(realpathSync(tree.sessionsDir), realpathSync(sessionFilePath))) {
    throw new Error(`Error: the session file resolves outside ${sessionsDir}/.`);
  }
  return sessionFilePath;
}

// `_sessions/<name>.md` or `<ticket>/_sessions/<name>.md`, relative to the sessions directory, or
// the same under the legacy `_aligndev`.
function isSessionFilePath(sessionsDir: string, path: string): boolean {
  const childPath = relative(sessionsDir, path);
  if (isAbsolute(childPath) || extname(path) !== ".md") return false;
  const segments = childPath.split(sep);
  if (segments.length === 2) return isSessionDirName(segments[0]);
  return segments.length === 3 && segments[0] !== ".." && isSessionDirName(segments[1]);
}

function isSessionDirName(name: string): boolean {
  // compat(aligndev): remove in v1
  return SESSION_DIR_NAMES.some((item) => item === name);
}

function renderSessionStatus(
  cwd: string,
  sessionFilePath: string,
  frontmatter: SessionFrontmatter,
): string {
  const identityLines =
    frontmatter.role === "assistant"
      ? [`assistantId: ${frontmatter.assistantId ?? ""}`, `owner: ${frontmatter.owner ?? ""}`]
      : [`agentId: ${frontmatter.agentId ?? ""}`];
  return [
    `sessionFile: ${displayPath(cwd, sessionFilePath)}`,
    ...identityLines,
    `sessionId: ${frontmatter.sessionId ?? ""}`,
    `agent: ${frontmatter.agent ?? ""}`,
    `profile: ${frontmatter.profile ?? ""}`,
    `model: ${frontmatter.model ?? ""}`,
    `effort: ${frontmatter.effort ?? ""}`,
    `status: ${frontmatter.status}`,
    `pid: ${frontmatter.pid ?? ""}`,
    `machineId: ${frontmatter.machineId ?? ""}`,
    `startedAt: ${frontmatter.startedAt}`,
    `endedAt: ${frontmatter.endedAt ?? ""}`,
    `exitReason: ${frontmatter.exitReason ?? ""}`,
    `contextTokens: ${frontmatter.contextTokens ?? ""}`,
    `contextCompacted: ${frontmatter.contextCompacted}`,
    `contextTokensError: ${frontmatter.contextTokensError ?? ""}`,
    `meta: ${frontmatter.meta ?? ""}`,
    "",
  ].join("\n");
}
