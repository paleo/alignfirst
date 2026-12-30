import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import { canonicalPath, type GitContext } from "@alignfirst/workspace/git";

import { openActivity } from "../activity.js";
import { type AlignfirstHome, alignfirstHomeLabel } from "../alignfirst-home.js";
import { callerAwareness } from "../assistant/caller-awareness.js";
import { ASSISTANT_HARNESS_VARIABLE } from "../assistant/harness-variables.js";
import {
  assistantIdentityKey,
  isAssistantIdentityKey,
  resolveCallerIdentity,
} from "../caller-identity.js";
import { toCliError } from "../cli-error.js";
import { type ConfigReport, readConfigReport } from "../commands/config.js";
import { runContext } from "../commands/context.js";
import { checkEffectivePlans } from "../commands/plans.js";
import { openTicket, renderTicketCatchup } from "../commands/ticket.js";
import type { CommandContext, Output } from "../context.js";
import { errorMessage } from "../errors.js";
import { listOf } from "../format.js";
import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import type { RunConfig } from "../harness/agent-adapter.js";
import { storageVariable } from "../harness/harness.js";
import {
  CODING_AGENT_IDS,
  type CodingAgentId,
  codingAgent,
  HARNESS_IDS,
  isQuotaSource,
  QUOTA_SOURCE_IDS,
} from "../harness/registry.js";
import { readMessageInput } from "../message-input.js";
import { assertPlansGate } from "../plans/layout.js";
import { SESSION_DIR_NAMES, SESSIONS_DIR } from "../plans/session-dirs.js";
import { reserveSideTicket as reserveSideTicketDir } from "../plans/ticket.js";
import { readPidStartTime } from "../process-probe.js";
import { resolveProjectConfig } from "../project-config.js";
import { type ItemName, layoutOf } from "../project-layout.js";
import { assistantSettingsOf } from "../settings.js";
import { createMemory, type Memory } from "../store/memory.js";
import { type AssistantLaunch, type CodeConfig, resolveCodeConfig } from "./code-config.js";
import { readLinkedGitCommonDir } from "./linked-worktree.js";
import { readMachineId } from "./machine-id.js";
import { resolveEfforts } from "./efforts.js";
import { describeModelFailure } from "./model-failure.js";
import {
  createExecutableModelResolver,
  createModelLists,
  type ExecutableModelResolver,
  type ModelLists,
} from "./model-resolution.js";
import {
  expandBuiltInAlias,
  expandModelAlias,
  NO_DECLARED_MODEL,
  resolveModels,
} from "./models.js";
import { showModels } from "./models-cli.js";
import { renderAuthenticationFailure, renderLoginInstructions } from "./login.js";
import { describeNativeStorage, modelDiscoveryContext, nativeContext } from "./native-context.js";
import { runOneShotAgent } from "./one-shot.js";
import { buildPrompt, PROTOCOLS } from "./prompt.js";
import { type QuotaReader, readQuota } from "./quota.js";
import { showQuota } from "./quota-cli.js";
import { runAgent } from "./run-agent.js";
import { type RunRole, roleGroup } from "./run-role.js";
import {
  applyCompletion,
  completedSessionPath,
  createSessionFile,
  currentSessionPath,
  findNewestSessionFile,
  listSessionRecords,
  reconcileSessionFile,
  RESULT_MARKER,
  type SessionFrontmatter,
  type SessionRecord,
  sessionDirsOf,
} from "./session-file.js";
import { quoteUsageLimit } from "./usage-limit.js";

// Distinct from 1 (ordinary run failure) so a script can branch on an auth failure that needs an
// operator re-login rather than a retry.
const EXIT_AUTH_REQUIRED = 2;

// A session recorded without a profile resumes on Pi's built-ins, which declare nothing.
const NO_DECLARED_RESUME_MODEL =
  "the selected profile declares no model. Pass --profile with a pi profile that declares models.";

const SESSION_OPTIONS = {
  protocol: { type: "string" },
  catchup: { type: "boolean", default: false },
  "message-file": { type: "string" },
  ticket: { type: "string" },
  message: { type: "string", short: "m" },
  model: { type: "string" },
  effort: { type: "string" },
  profile: { type: "string" },
  meta: { type: "string" },
  quiet: { type: "boolean" },
  help: { type: "boolean", short: "h", default: false },
} as const;

// `alignfirst assistant new|resume` take no protocol, catch-up or side ticket. `runAssistant`
// answers their help.
const ASSISTANT_SESSION_OPTIONS = {
  "message-file": { type: "string" },
  message: { type: "string", short: "m" },
  model: { type: "string" },
  effort: { type: "string" },
  profile: { type: "string" },
  meta: { type: "string" },
  quiet: { type: "boolean" },
} as const;

// Items the agent would not find in the repository: a new session gets `alignfirst context`.
const CONTEXT_COMPANION_ITEMS: readonly ItemName[] = [
  "alignfirst",
  ".alignfirst-instructions",
  "docs",
  ".plans",
];

const ASSISTANT_MESSAGE_ERROR = "Error: --message or --message-file is required.";
const PROBE_PROMPT = "hey";
// A probe that hangs would hold the wait for a usage limit.
const PROBE_TIMEOUT_MS = 5 * 60_000;
const PRIVATE_DIRECTORY_MODE = 0o700;
const TICKET_PATH_ERROR =
  "Error: --ticket must be a single path segment " +
  "(letters, digits, '.', '-', '_'); no path separators or '..'.";

// The dependencies of `code` that tests replace.
export interface CodeOverrides {
  modelResolver?: ExecutableModelResolver;
  modelLists?: ModelLists;
  quotaReader?: QuotaReader;
}

interface RoleContext extends CommandContext {
  // The group's role: `code` reads and writes agent runs, `assistant` assistant runs.
  role: RunRole;
}

interface CodeContext extends RoleContext {
  modelResolver: ExecutableModelResolver;
  modelLists: ModelLists;
  memory: Memory;
  quotaReader: QuotaReader;
}

// Where the working directory's session files and work files live.
interface SessionTree {
  // Real path of the working directory, the base of the printed paths.
  cwd: string;
  // The `.plans`-shaped directory holding the `_sessions/` session directories.
  sessionsDir: string;
  machineId: string;
}

export type CodeCommand =
  | { kind: "help"; profile?: string; subcommand?: "status" | "models" }
  | { kind: "status"; target: StatusTarget; includeResult: boolean }
  | { kind: "quota"; profile?: string; refresh: boolean }
  | { kind: "models"; profile?: string; refresh: boolean }
  | { kind: "session"; args: SessionArgs };

export type StatusTarget =
  | { kind: "file"; sessionFile: string }
  | { kind: "ticket"; ticket: string }
  | { kind: "noTicket" }
  | { kind: "meta"; meta: string };

// `resume` undefined means a new session.
export interface SessionArgs {
  profile?: string;
  resume?: string;
  ticket?: string;
  noTicket: boolean;
  protocol?: string;
  catchup?: boolean;
  messageFile?: string;
  message?: string;
  model?: string;
  effort?: string;
  meta?: string;
  quiet?: boolean;
}

/** What the dispatcher supervisor imposes on a run of the engine. No argument and no variable sets it. */
export interface SupervisedLaunch {
  dispatcherId: string;
  /** A turn of the dispatcher itself. Otherwise an assistant on a ticket, owned by the dispatcher. */
  turn: boolean;
}

/** A run that a dispatcher session queues, checked as far as its session allows. */
export interface QueuedRunRequest {
  ticket: string;
  /** The session to resume. Absent for a new assistant. */
  resume?: string;
  message: string;
  profile?: string;
  /** The profile that the run gets, given or not. Absent for the built-in one of the harness. */
  resolvedProfile?: string;
  model?: string;
  /** The model that the run gets, given or not. Absent for the default one of the harness. */
  resolvedModel?: string;
  effort?: string;
  meta?: string;
}

export function runCode(
  ctx: CommandContext,
  args: string[],
  role: RunRole = "agent",
): Promise<number> {
  return withCodeContext(ctx, role, (codeCtx) => runCodeCommand(codeCtx, args));
}

/** A run that the dispatcher supervisor starts: a turn of the dispatcher, or one of its assistants. */
export function runSupervisedAssistant(
  ctx: CommandContext,
  args: SessionArgs,
  supervised: SupervisedLaunch,
): Promise<number> {
  return withCodeContext(ctx, "assistant", (codeCtx) => launchSession(codeCtx, args, supervised));
}

async function withCodeContext(
  ctx: CommandContext,
  role: RunRole,
  action: (codeCtx: CodeContext) => Promise<number>,
): Promise<number> {
  const memory = createMemory(ctx.alignfirstHome);
  try {
    return await action(codeContextOf(ctx, memory, role));
  } catch (error) {
    throw toCliError(error);
  } finally {
    memory.close();
  }
}

function codeContextOf(ctx: CommandContext, memory: Memory, role: RunRole): CodeContext {
  const overrides = ctx.codeOverrides;
  return {
    ...ctx,
    role,
    modelResolver: overrides?.modelResolver ?? createExecutableModelResolver({}, { memory }),
    modelLists: overrides?.modelLists ?? createModelLists(memory),
    memory,
    quotaReader: overrides?.quotaReader ?? readQuota,
  };
}

async function runCodeCommand(ctx: CodeContext, tokens: string[]): Promise<number> {
  const command = parseCodeArgs(tokens, ctx.form, ctx.role);
  if (command.kind === "status") return showStatus(ctx, command.target, command.includeResult);
  if (command.kind === "help" && command.subcommand !== undefined) {
    ctx.stdout.write(renderSubcommandHelp(command.subcommand, ctx.form));
    return 0;
  }
  if (command.kind === "session") return await launchSession(ctx, command.args);
  const settings = assistantSettingsOf(ctx);
  if (command.kind === "help" && settings.invalidFile !== undefined) {
    ctx.stdout.write(renderUnresolvedHelp(settings.invalidFile, ctx.form));
    return 0;
  }
  if (command.kind === "models") return await showModels(ctx, settings, command);
  if (command.kind === "quota") return await showQuota(ctx, settings, command);
  const code = resolveCodeConfig(settings, ctx, {
    project: readReport(ctx).assistant,
    explicit: command.profile,
  });
  const efforts = resolveEfforts(code.harness, code.efforts);
  ctx.stdout.write(renderHelp(code, resolveModels(code), efforts, ctx));
  return 0;
}

async function launchSession(
  ctx: CodeContext,
  args: SessionArgs,
  supervised?: SupervisedLaunch,
): Promise<number> {
  loadMessage(args, ctx.cwd);
  const { code, report, resumed, assistant, agentId } = prepareLaunch(ctx, args, supervised);
  const { tree, allRecords } = resumed ?? readSessionState(report, ctx);
  const records = allRecords.filter((record) => record.frontmatter.role === ctx.role);
  return await runSession(ctx, {
    args,
    code,
    report,
    tree,
    records,
    previous: resumed?.previous,
    assistant,
    agentId,
    supervised,
  });
}

interface PreparedLaunch {
  code: CodeConfig;
  report: ConfigReport;
  resumed: ResumedState | undefined;
  // Set for the role `assistant`.
  assistant: AssistantLaunch | undefined;
  // Set for the role `agent`.
  agentId: string | undefined;
}

// The checks of a launch that write nothing. The message is loaded.
function prepareLaunch(
  ctx: RoleContext,
  args: SessionArgs,
  supervised?: SupervisedLaunch,
): PreparedLaunch {
  const settings = assistantSettingsOf(ctx);
  const report = readReport(ctx);
  validateEffectivePlans(ctx);
  const resumed = args.resume === undefined ? undefined : readResume(report, ctx, args.resume);
  const previous = resumed?.previous;
  const assistant =
    ctx.role === "agent" ? undefined : assistantLaunch(args, previous, ctx.form, supervised);
  const agentId = ctx.role === "agent" ? launchedAgentId(previous) : undefined;
  const code = resolveCodeConfig(settings, ctx, {
    project: report.assistant,
    explicit: args.profile,
    recorded: previous?.frontmatter.profile,
    assistant,
    agentId,
  });
  const validationError = validateSessionArgs(
    args,
    resolveModels(code),
    resolveEfforts(code.harness, code.efforts),
    ctx.role,
  );
  if (validationError !== undefined) throw new Error(validationError);
  assertSandboxServes(args, code, report, ctx.cwd);
  return { code, report, resumed, assistant, agentId };
}

interface SessionState {
  tree: SessionTree;
  allRecords: SessionRecord[];
}

interface ResumedState extends SessionState {
  previous: SessionRecord;
}

function readResume(report: ConfigReport, ctx: RoleContext, resume: string): ResumedState {
  const state = readSessionState(report, ctx);
  return { ...state, previous: resumedRecord(resume, state.allRecords, ctx.role) };
}

function readSessionState(report: ConfigReport, ctx: CommandContext): SessionState {
  const tree = sessionTreeOf(report, ctx);
  return { tree, allRecords: listSessionRecords(tree.sessionsDir, tree.machineId) };
}

// The latest record of the resumed session among the records of the role. A session of the other
// role names the command that resumes it.
function resumedRecord(resume: string, records: SessionRecord[], role: RunRole): SessionRecord {
  const matches = records.filter((record) => record.frontmatter.sessionId === resume);
  const own = matches.filter((record) => record.frontmatter.role === role);
  if (own.length > 0) return latestRecord(own);
  if (matches.length > 0) {
    const other = otherRole(role);
    throw new Error(
      `Error: session ${resume} is ${describeRole(other)}; resume it with ` +
        `\`alignfirst ${roleGroup(other)} resume\`.`,
    );
  }
  throw new Error(
    unknownResumeError(
      resume,
      records.filter((record) => record.frontmatter.role === role),
    ),
  );
}

function otherRole(role: RunRole): RunRole {
  return role === "agent" ? "assistant" : "agent";
}

function describeRole(role: RunRole): string {
  return role === "agent" ? "a coding-agent run" : "an AlignFirst Assistant run";
}

// A new assistant gets a fresh identity. A resumed one keeps its own, so it keeps its watches. A
// turn of a dispatcher has the identity of the dispatcher, in every session. An assistant that the
// supervisor runs on a ticket is dispatched, new or resumed.
function assistantLaunch(
  args: SessionArgs,
  previous: SessionRecord | undefined,
  form: string,
  supervised?: SupervisedLaunch,
): AssistantLaunch {
  if (supervised?.turn === true) return turnLaunch(args, previous, supervised.dispatcherId);
  const dispatched = supervised !== undefined;
  if (previous === undefined) return { id: createRunnerId(), dispatcher: false, dispatched };
  const { assistantId, dispatcher } = previous.frontmatter;
  if (dispatcher) {
    throw new Error(
      `Error: session ${args.resume} is a dispatcher; \`${form} dispatcher run\` continues it.`,
    );
  }
  if (assistantId === null) {
    throw new Error(
      `Error: session ${args.resume} has no recorded assistant ID; start a new session with ` +
        "`alignfirst assistant new`.",
    );
  }
  return { id: assistantId, dispatcher: false, dispatched };
}

function turnLaunch(
  args: SessionArgs,
  previous: SessionRecord | undefined,
  dispatcherId: string,
): AssistantLaunch {
  if (previous !== undefined) {
    const { assistantId, dispatcher } = previous.frontmatter;
    if (!dispatcher || assistantId !== dispatcherId) {
      throw new Error(
        `Error: session ${args.resume} is not a session of the dispatcher ${dispatcherId}.`,
      );
    }
  }
  return { id: dispatcherId, dispatcher: true, dispatched: false };
}

function createRunnerId(): string {
  return randomBytes(4).toString("hex");
}

// A resumed coding agent keeps its ID, so it keeps its address and its watches. A record of an
// older CLI holds none.
function launchedAgentId(previous: SessionRecord | undefined): string {
  return previous?.frontmatter.agentId ?? createRunnerId();
}

function assertSandboxServes(
  args: SessionArgs,
  { harness, skipPermissions }: CodeConfig,
  { companion }: ConfigReport,
  cwd: string,
): void {
  const { sandbox } = codingAgent(harness).launch;
  if (skipPermissions || sandbox?.refuse === undefined) return;
  const refusal = sandbox.refuse({
    cwd: realpathSync(cwd),
    companion:
      companion === null
        ? undefined
        : { registered: companion.dir, canonical: canonicalPath(companion.dir) },
    newSession: args.resume === undefined,
  });
  if (refusal !== undefined) throw new Error(refusal);
}

/** The first turn of a dispatcher session, with the options of `dispatcher run`. */
export interface FirstTurn {
  startPath: string;
  profile?: string;
  model?: string;
  effort?: string;
  message: string;
}

/** The profile and the model that a run gets. A usage limit refuses the two together. */
export interface RunTarget {
  /** Undefined for the built-in profile of the harness. */
  profile: string | undefined;
  /** Undefined for the default model of the harness. */
  model: string | undefined;
}

/**
 * The checks of the first turn of a dispatcher session that can run before anything is stored.
 * Returns what the turns of the session run on.
 */
export function checkTurnLaunch(ctx: CommandContext, turn: FirstTurn): RunTarget {
  const { startPath, ...options } = turn;
  const args = { ...options, noTicket: false };
  // A dispatcher has no ID before its first run, and the checks of a new session judge none.
  const supervised: SupervisedLaunch = { dispatcherId: "unassigned", turn: true };
  const { code } = prepareLaunch(assistantContextAt(ctx, startPath), args, supervised);
  return targetOf(args, code, undefined);
}

function targetOf(
  args: SessionArgs,
  code: CodeConfig,
  previous: SessionRecord | undefined,
): RunTarget {
  return { profile: code.profile ?? undefined, model: selectModel(args, code, previous) };
}

// The checks resolve the project of `cwd`, whatever the project that `ctx` has read.
function assistantContextAt(ctx: CommandContext, cwd: string): RoleContext {
  return {
    ...ctx,
    role: "assistant",
    cwd,
    layout: undefined,
    configSelection: undefined,
    projectConfig: undefined,
  };
}

/** What a probe found: the exit reason of its run, and the usage limit that refused it, if any. */
export interface LimitProbe {
  exitReason: string;
  /** The sentence of the usage limit, and nothing else of the error. */
  limit?: string;
  /** The reset that the harness announced, as an ISO date. */
  limitResetsAt?: string;
}

/**
 * Probes what a usage limit refused. One prompt goes to the same harness, profile and model, from
 * a private directory without a project: the run has no tool, no role in its prompt and no
 * session file.
 */
export async function probeLimit(ctx: CommandContext, target: RunTarget): Promise<LimitProbe> {
  const args = { ...target, noTicket: false, message: PROBE_PROMPT };
  const { code } = prepareLaunch({ ...ctx, role: "assistant" }, args);
  const result = await runOneShotAgent(ctx, {
    cwd: probeDirectory(ctx.alignfirstHome),
    prompt: PROBE_PROMPT,
    profile: { code, model: target.model },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  const { exitReason, limitResetsAt } = result;
  if (result.authRequired) {
    ctx.stderr.write(`${renderAuthenticationFailure(code, ctx.cwd).instructions}\n`);
  }
  return {
    exitReason,
    limit: quoteUsageLimit(result.result),
    limitResetsAt: limitResetsAt ?? undefined,
  };
}

// A harness applies the project settings of its directory, which may redirect its requests with
// the login of the account. Another local user could write them in a shared temporary directory.
function probeDirectory(alignfirstHome: AlignfirstHome): string {
  const dir = join(alignfirstHome.path, "probe");
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  return dir;
}

/** The dispatcher session that queues a run. */
export interface QueueingPlace {
  startPath: string;
  /** The profile of `dispatcher run`, which a new assistant gets by default. */
  profile: string | undefined;
}

/**
 * The checks of a launch that hold in the session of the dispatcher. The executable model and the
 * launch guards wait for the run itself.
 */
export function checkQueuedRun(
  ctx: CommandContext,
  tokens: string[],
  place: QueueingPlace,
): QueuedRunRequest {
  const command = parseCodeArgs(tokens, ctx.form, "assistant");
  if (command.kind !== "session") throw new Error("Error: only a new or resumed run is queued.");
  const { args } = command;
  loadMessage(args, ctx.cwd);
  const { resume, message, profile, model, effort, meta } = args;
  if (message === undefined) throw new Error(ASSISTANT_MESSAGE_ERROR);
  const { code, resumed } = prepareLaunch(assistantContextAt(ctx, place.startPath), {
    ...args,
    profile: profile ?? (resume === undefined ? place.profile : undefined),
  });
  const ticket = queuedTicket(args, resumed?.previous);
  const target = targetOf(args, code, resumed?.previous);
  return {
    ticket,
    resume,
    message,
    profile,
    resolvedProfile: target.profile,
    model,
    resolvedModel: target.model,
    effort,
    meta,
  };
}

function queuedTicket(args: SessionArgs, previous: SessionRecord | undefined): string {
  const ticket = launchTicket(args, previous, "assistant");
  if (ticket !== undefined) return ticket;
  throw new Error(
    args.resume === undefined
      ? "Error: --ticket is required: a dispatcher starts each assistant on a ticket."
      : `Error: session ${args.resume} has no recorded ticket: a dispatcher resumes an assistant on a ticket.`,
  );
}

function renderSubcommandHelp(subcommand: "status" | "models", form: string): string {
  if (subcommand === "status") {
    return `${form} code status (<session-file> | --ticket <id> | --no-ticket | --meta <key>) [--result]\nRead the durable metadata of a coding-agent run without reading settings. \`${form} assistant status\` reads an assistant run.\n`;
  }
  return `${form} code models [--profile <name>] [--refresh]
Show the accepted model names of each enabled coding profile, or of --profile, and the model each
name selects in the remembered model list. The project's profile selection does not apply.
--refresh looks the lists up again first, and exits with 1 when a pattern has no single match. A
fixed selector is shown as written: the first launch checks it.
`;
}

function showStatus(ctx: CodeContext, target: StatusTarget, includeResult: boolean): number {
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

// The ticket, catch-up and context functions read the project configuration from the context.
function readReport(ctx: CommandContext): ConfigReport {
  ctx.projectConfig = resolveProjectConfig(layoutOf(ctx));
  return readConfigReport(ctx);
}

// Every failure points to the authorized preparation.
function validateEffectivePlans(ctx: CommandContext): void {
  try {
    checkEffectivePlans(ctx);
  } catch (error) {
    throw new Error(
      `${errorMessage(error)}\nSee the \`work-files-setup\` topic of \`${ctx.form} assistant guide\` for authorized preparation.`,
    );
  }
}

function sessionTreeOf(report: ConfigReport, ctx: CommandContext): SessionTree {
  return {
    cwd: realpathSync(ctx.cwd),
    sessionsDir: report.locations._sessions.path,
    machineId: readMachineId(ctx.alignfirstHome),
  };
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

function loadMessage(args: SessionArgs, cwd: string): void {
  args.message = readMessageInput(cwd, args.message, args.messageFile);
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

// Relative to the working directory when inside it, absolute otherwise.
function displayPath(cwd: string, path: string): string {
  const childPath = relative(cwd, path);
  if (
    childPath === "" ||
    childPath === ".." ||
    childPath.startsWith(`..${sep}`) ||
    isAbsolute(childPath)
  ) {
    return path;
  }
  return childPath;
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

export function parseCodeArgs(
  tokens: string[],
  form: string,
  role: RunRole = "agent",
): CodeCommand {
  const [command, ...rest] = tokens;
  if (role === "assistant") return parseAssistantCommand(command, rest, form);
  switch (command) {
    case undefined:
      throw new Error(`Error: no command given. Run \`${form} code --help\`.`);
    case "--help":
    case "-h":
      return parseHelpCommand(tokens);
    case "--profile":
      return parseHelpCommand(tokens);
    case "new":
      return parseNewCommand(rest);
    case "resume":
      return parseResumeCommand(rest);
    case "status":
      return parseStatusCommand(rest, "agent");
    case "quota":
      return parseQuotaCommand(rest);
    case "models":
      return parseModelsCommand(rest);
    default:
      throw new Error(`Error: unknown command "${command}". Run \`${form} code --help\`.`);
  }
}

function parseAssistantCommand(
  command: string | undefined,
  tokens: string[],
  form: string,
): CodeCommand {
  switch (command) {
    case "new":
      return parseAssistantNewCommand(tokens);
    case "resume":
      return parseAssistantResumeCommand(tokens);
    case "status":
      return parseStatusCommand(tokens, "assistant");
    default:
      throw new Error(`Error: unknown command "${command}". Run \`${form} assistant --help\`.`);
  }
}

function parseStatusCommand(tokens: string[], role: RunRole): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: {
      ticket: { type: "string" },
      "no-ticket": { type: "boolean", default: false },
      meta: { type: "string" },
      result: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: true,
  });
  if (values.help) return { kind: "help", subcommand: "status" };
  const targetCount =
    positionals.length +
    Number(values.ticket !== undefined) +
    Number(values["no-ticket"]) +
    Number(values.meta !== undefined);
  if (targetCount !== 1) {
    throw new Error(
      `Error: \`alignfirst ${roleGroup(role)} status\` takes exactly one of <session-file>, ` +
        "--ticket <id>, --no-ticket or --meta <key>.",
    );
  }
  const includeResult = values.result;
  if (values.meta !== undefined)
    return { kind: "status", target: { kind: "meta", meta: values.meta }, includeResult };
  if (values.ticket !== undefined) {
    if (!isPathSafeTicket(values.ticket)) throw new Error(TICKET_PATH_ERROR);
    return { kind: "status", target: { kind: "ticket", ticket: values.ticket }, includeResult };
  }
  if (values["no-ticket"]) return { kind: "status", target: { kind: "noTicket" }, includeResult };
  return { kind: "status", target: { kind: "file", sessionFile: positionals[0] }, includeResult };
}

function parseNewCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: { ...SESSION_OPTIONS, "no-ticket": { type: "boolean", default: false } },
    strict: true,
  });
  if (values.help)
    return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
  return {
    kind: "session",
    args: {
      profile: values.profile,
      ticket: values.ticket,
      noTicket: values["no-ticket"],
      quiet: values.quiet,
      protocol: values.protocol,
      catchup: values.catchup,
      messageFile: values["message-file"],
      message: values.message,
      model: values.model,
      effort: values.effort,
      meta: values.meta,
    },
  };
}

function parseResumeCommand(tokens: string[]): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: SESSION_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  if (values.help)
    return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
  if (positionals.length !== 1) {
    throw new Error("Error: `alignfirst code resume` takes exactly one <sessionId>.");
  }
  return {
    kind: "session",
    args: {
      resume: positionals[0],
      profile: values.profile,
      ticket: values.ticket,
      noTicket: false,
      quiet: values.quiet,
      protocol: values.protocol,
      catchup: values.catchup,
      messageFile: values["message-file"],
      message: values.message,
      model: values.model,
      effort: values.effort,
      meta: values.meta,
    },
  };
}

function parseAssistantNewCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: {
      ...ASSISTANT_SESSION_OPTIONS,
      ticket: { type: "string" },
    },
    strict: true,
  });
  return { kind: "session", args: { ...assistantSessionArgs(values), ticket: values.ticket } };
}

function parseAssistantResumeCommand(tokens: string[]): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: ASSISTANT_SESSION_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    throw new Error("Error: `alignfirst assistant resume` takes exactly one <sessionId>.");
  }
  return { kind: "session", args: { ...assistantSessionArgs(values), resume: positionals[0] } };
}

interface AssistantOptionValues {
  "message-file"?: string;
  message?: string;
  model?: string;
  effort?: string;
  profile?: string;
  meta?: string;
  quiet?: boolean;
}

function assistantSessionArgs(values: AssistantOptionValues): SessionArgs {
  return {
    profile: values.profile,
    noTicket: false,
    quiet: values.quiet,
    messageFile: values["message-file"],
    message: values.message,
    model: values.model,
    effort: values.effort,
    meta: values.meta,
  };
}

function parseModelsCommand(tokens: string[]): CodeCommand {
  const { help, ...options } = parseReadingArgs(tokens);
  return help ? { kind: "help", subcommand: "models" } : { kind: "models", ...options };
}

// The options of a command that reports remembered readings.
function parseReadingArgs(tokens: string[]): { help: boolean; profile?: string; refresh: boolean } {
  const { values } = parseArgs({
    args: tokens,
    options: {
      help: { type: "boolean", short: "h", default: false },
      profile: { type: "string" },
      refresh: { type: "boolean", default: false },
    },
    strict: true,
  });
  const profile = values.profile === undefined ? {} : { profile: values.profile };
  return { help: values.help, ...profile, refresh: values.refresh };
}

function parseQuotaCommand(tokens: string[]): CodeCommand {
  const { help, refresh, ...profile } = parseReadingArgs(tokens);
  return help ? { kind: "help", ...profile } : { kind: "quota", ...profile, refresh };
}

function parseHelpCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: {
      help: { type: "boolean", short: "h", default: false },
      profile: { type: "string" },
    },
    strict: true,
  });
  return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
}

export function validateSessionArgs(
  args: SessionArgs,
  models: readonly string[],
  efforts: readonly string[],
  role: RunRole = "agent",
): string | undefined {
  const isNew = args.resume === undefined;
  const hasMessage = args.message !== undefined && args.message.trim() !== "";
  if (args.protocol !== undefined && !(PROTOCOLS as readonly string[]).includes(args.protocol)) {
    return `Error: --protocol must be one of: ${PROTOCOLS.join(", ")}.`;
  }
  if (args.model !== undefined) {
    if (args.model.trim() === "") return "Error: --model must be nonblank.";
    if (models.length === 0) {
      return isNew
        ? `Error: --model is not accepted: ${NO_DECLARED_MODEL}, or omit --model.`
        : `Error: --model is not accepted: ${NO_DECLARED_RESUME_MODEL}`;
    }
    if (!models.includes(args.model)) {
      return `Error: --model must be one of: ${models.join(", ")}.`;
    }
  }
  if (args.effort !== undefined && !efforts.includes(args.effort)) {
    return `Error: --effort must be one of: ${efforts.join(", ")}.`;
  }
  if (args.protocol === undefined && !hasMessage && args.catchup !== true) {
    return role === "assistant"
      ? ASSISTANT_MESSAGE_ERROR
      : "Error: --message is required when --protocol is not specified.";
  }
  if (!isNew && args.catchup === true) {
    return "Error: --catchup is for `new` only; a resumed session already holds the history.";
  }
  if (args.ticket !== undefined && args.noTicket) {
    return "Error: --ticket and --no-ticket are mutually exclusive.";
  }
  if (args.noTicket && args.protocol === undefined) {
    return "Error: --no-ticket requires --protocol.";
  }
  if (isNew && args.protocol !== undefined && args.ticket === undefined && !args.noTicket) {
    return "Error: --ticket or --no-ticket is required with `new --protocol`.";
  }
  if (["spec", "aad"].includes(args.protocol ?? "") && !hasMessage) {
    return `Error: --protocol ${args.protocol} requires --message.`;
  }
  if (args.ticket !== undefined && !isPathSafeTicket(args.ticket)) {
    return TICKET_PATH_ERROR;
  }
  return;
}

// The ticket becomes a `.plans/<ticket>/_sessions/…` path segment. Ticket formats vary by
// consumer repo (numeric here, but e.g. `AB-123` elsewhere), so allow a permissive charset while
// blocking path separators and `..` traversal that could escape `.plans/`.
function isPathSafeTicket(ticket: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(ticket) && ticket !== "." && !ticket.includes("..");
}

interface SessionLaunch {
  args: SessionArgs;
  code: CodeConfig;
  report: ConfigReport;
  tree: SessionTree;
  // The records of the role.
  records: SessionRecord[];
  previous: SessionRecord | undefined;
  assistant: AssistantLaunch | undefined;
  agentId: string | undefined;
  supervised: SupervisedLaunch | undefined;
}

// `alignfirst code` always runs the selected coding agent in the foreground and blocks until it
// exits, as `alignfirst assistant` does with an assistant. The caller backgrounds it with its own
// harness's facility (OpenClaw's `exec` tool, a coding agent's background task): the CLI owns no
// backgrounding or callback. The per-run session file is the durable result handoff: on completion
// the frontmatter carries the session id and status, and the `---- Result ----` block carries the
// outcome for a waking caller (or a human).
async function runSession(ctx: CodeContext, launch: SessionLaunch): Promise<number> {
  const { args, code, report, tree, records, previous, assistant, agentId, supervised } = launch;
  const { harness: agent } = code;
  const resolvedTicket = launchTicket(args, previous, ctx.role);
  const guardError = checkLaunchGuards(
    args,
    agent,
    tree.cwd,
    resolvedTicket,
    records,
    tree.machineId,
    previous,
  );
  if (guardError) {
    ctx.stderr.write(`${guardError}\n`);
    return 1;
  }

  const model = selectModel(args, code, previous);
  const effort = selectEffort(args, code, previous);
  const now = new Date();
  const ticket = args.noTicket ? reserveSideTicket(ctx) : resolvedTicket;
  if (ticket !== undefined && !args.noTicket && args.resume === undefined) openTicket(ctx, ticket);
  let catchupContent: string | undefined;
  if (args.catchup === true) {
    if (ticket === undefined) {
      throw new Error("Error: --catchup requires a resolved ticket; provide --ticket <id>.");
    }
    catchupContent = renderTicketCatchup(ctx, ticket);
  }
  const contextContent =
    args.resume === undefined &&
    ctx.role === "agent" &&
    companionInUse(report, CONTEXT_COMPANION_ITEMS)
      ? loadContext(ctx)
      : undefined;
  const owner = ownerOf(ctx, supervised);
  const sessionFilePath = createSessionFile(
    tree.sessionsDir,
    ticket,
    now,
    buildFrontmatter({
      args,
      role: ctx.role,
      agent,
      profile: code.profile,
      model,
      effort,
      meta: args.meta ?? previous?.frontmatter.meta ?? undefined,
      now,
      realCwd: tree.cwd,
      ticket,
      machineId: tree.machineId,
      assistant,
      agentId,
      owner,
    }),
  );
  ctx.stdout.write(`Session file: ${displayPath(tree.cwd, sessionFilePath)}\n\n`);
  // The termination path ends with `process.exit`, which removes the record too. The supervisor
  // holds the record of its dispatcher, between the turns too.
  const activity =
    supervised?.turn === true
      ? undefined
      : openActivity(ctx.alignfirstHome, {
          kind: ctx.role,
          owner,
          assistantId: assistant?.id ?? null,
          agentId: agentId ?? null,
          cwd: tree.cwd,
          ticket: ticket ?? null,
          sessionFile: resolve(sessionFilePath),
        });
  try {
    return await runRecordedSession({
      args,
      code,
      ctx,
      report,
      ticket,
      dispatcher: assistant?.dispatcher ?? false,
      resumedOutsideSupervisor: isResumedOutsideSupervisor(ctx, args, records, supervised),
      sessionFilePath,
      model,
      effort,
      catchupContent,
      contextContent,
    });
  } finally {
    activity?.close();
  }
}

// An assistant's ticket is `--ticket`, or the recorded one on resume. An agent's may also come from
// its message.
function launchTicket(
  args: SessionArgs,
  previous: SessionRecord | undefined,
  role: RunRole,
): string | undefined {
  if (args.noTicket) return;
  if (args.ticket !== undefined) return args.ticket;
  if (args.resume !== undefined) return previous?.frontmatter.ticket ?? undefined;
  if (role === "agent") return inferTicketFromMessage(args.message ?? "");
  return;
}

// The caller identity key of the launcher. The dispatcher owns the assistants its supervisor starts.
function ownerOf(ctx: CodeContext, supervised: SupervisedLaunch | undefined): string | null {
  if (supervised?.turn === false) return assistantIdentityKey(supervised.dispatcherId);
  return resolveCallerIdentity(ctx.env)?.key ?? null;
}

// Only a dispatcher owns an assistant: `assistant new` and `resume` are refused to an assistant on
// a ticket. A resume by hand that succeeded gave the notice. One that failed may not have reached
// the session, so the next one gives it again.
function isResumedOutsideSupervisor(
  ctx: CodeContext,
  { resume }: SessionArgs,
  records: SessionRecord[],
  supervised: SupervisedLaunch | undefined,
): boolean {
  if (ctx.role !== "assistant" || supervised !== undefined || resume === undefined) return false;
  const informed = records.filter(
    ({ frontmatter }) =>
      frontmatter.sessionId === resume &&
      (isDispatched(frontmatter) || frontmatter.status === "succeeded"),
  );
  return informed.length > 0 && isDispatched(latestRecord(informed).frontmatter);
}

function isDispatched({ owner }: SessionFrontmatter): boolean {
  return owner !== null && isAssistantIdentityKey(owner);
}

interface RecordedRun {
  args: SessionArgs;
  code: CodeConfig;
  ctx: CodeContext;
  report: ConfigReport;
  ticket: string | undefined;
  dispatcher: boolean;
  resumedOutsideSupervisor: boolean;
  sessionFilePath: string;
  model: string | undefined;
  effort: string | undefined;
  catchupContent: string | undefined;
  contextContent: string | undefined;
}

// Runs the agent of a session whose file is written, and reports its outcome.
async function runRecordedSession(run: RecordedRun): Promise<number> {
  const { args, code, ctx, sessionFilePath } = run;
  const { harness: agent } = code;
  const selector = expandBuiltInAlias(code, expandModelAlias(run.model, code.modelAliases));
  let executableModel: string | undefined;
  try {
    executableModel = await ctx.modelResolver(
      agent,
      selector,
      modelDiscoveryContext(code, ctx.cwd),
    );
  } catch (error) {
    return failModelResolution(ctx, code, args, sessionFilePath, selector, error);
  }

  const runConfig = buildRunConfig({
    role: ctx.role,
    args,
    code,
    report: run.report,
    ticket: run.ticket,
    dispatcher: run.dispatcher,
    resumedOutsideSupervisor: run.resumedOutsideSupervisor,
    awareness: callerAwareness(ctx),
    cwd: ctx.cwd,
    sessionFilePath,
    executableModel,
    effort: run.effort,
    catchupContent: run.catchupContent,
    contextContent: run.contextContent,
    form: ctx.form,
    env: ctx.env,
  });
  createMissingCompanion(run.report);
  const result = await runAgent(runConfig, HARNESS_ADAPTERS[agent].agent, ctx.stdout);
  const completedPath = completedSessionPath(sessionFilePath);

  if (args.resume === undefined && result.sessionId) {
    ctx.stdout.write(`\nSession ID: ${result.sessionId}\n`);
  }
  if (result.authRequired) {
    writeFailureDiagnostic(ctx, completedPath, runConfig.authenticationFailure.instructions);
    return EXIT_AUTH_REQUIRED;
  }
  if (result.status === "succeeded") return 0;
  // A usage limit tells nothing of the conversation.
  const hint =
    args.resume === undefined || result.exitReason === "usage_limit"
      ? ""
      : " Check that the native conversation exists in this configuration; select the correct --profile or start a new session. No account fallback was attempted.";
  writeFailureDiagnostic(
    ctx,
    completedPath,
    `${nativeContext(code)}: ${failureDiagnostic(agent, result.result)}${hint}`,
  );
  return 1;
}

function reserveSideTicket(ctx: CodeContext): string {
  const plans = layoutOf(ctx).locations[".plans"];
  assertPlansGate(ctx.cwd, plans, ctx.form, ctx);
  return reserveSideTicketDir(plans.path);
}

// Some of the given items exists in the companion directory.
function companionInUse(report: ConfigReport, items: readonly ItemName[]): boolean {
  return items.some((item) => {
    const location = report.locations[item];
    return location.in === "companion" && location.exists;
  });
}

// The output of `<form> context`, which fails on a nonzero result.
function loadContext(ctx: CodeContext): string {
  const stdout = createOutputBuffer();
  const stderr = createOutputBuffer();
  const code = runContext({ ...ctx, stdout, stderr }, []);
  if (code !== 0) throw new Error(stderr.text().trim() || `${ctx.form} context failed`);
  return stdout.text();
}

interface OutputBuffer extends Output {
  text(): string;
}

function createOutputBuffer(): OutputBuffer {
  const chunks: string[] = [];
  return {
    write: (text) => {
      chunks.push(text);
    },
    text: () => chunks.join(""),
  };
}

function failModelResolution(
  ctx: CodeContext,
  code: CodeConfig,
  args: SessionArgs,
  sessionFilePath: string,
  selector: string | undefined,
  error: unknown,
): number {
  const { message, authRequired } = describeModelFailure(code, ctx.cwd, selector, error);
  const completedPath = applyCompletion(sessionFilePath, {
    status: "failed",
    endedAt: new Date().toISOString(),
    exitReason: authRequired ? "auth_required" : "error",
    sessionId: args.resume ?? null,
    result: message,
  });
  writeFailureDiagnostic(ctx, completedPath, message);
  return authRequired ? EXIT_AUTH_REQUIRED : 1;
}

function writeFailureDiagnostic(ctx: CodeContext, sessionFilePath: string, message: string): void {
  ctx.stderr.write(
    `alignfirst ${roleGroup(ctx.role)}: ${message}\nSession file: ${displayPath(ctx.cwd, sessionFilePath)}\n`,
  );
}

// Keep arbitrary provider output (which may contain credentials) in the durable file.
function failureDiagnostic(agent: CodingAgentId, result: string): string {
  if (result.includes("ENOENT"))
    return `${agent} could not start; check its installation and PATH.`;
  if (result.includes("Could not send prompt:")) {
    return `Could not send the prompt to ${agent}; inspect the session file before retrying.`;
  }
  return `${agent} run failed; inspect the session file for the failure details.`;
}

// Fail-fast launch guards, run against the (healed) session records before anything is written.
// Returns the error to print, or `undefined` when the launch may proceed.
export function checkLaunchGuards(
  args: SessionArgs,
  agent: CodingAgentId,
  realCwd: string,
  ticket: string | undefined,
  records: SessionRecord[],
  machineId: string,
  previous?: SessionRecord,
): string | undefined {
  if (args.resume !== undefined) {
    // A resumed run writes a new session file carrying the same sessionId as the original, so one
    // id can match several records — a running status on any of them blocks.
    const matches = records.filter((r) => r.frontmatter.sessionId === args.resume);
    if (matches.length === 0) return unknownResumeError(args.resume, records);
    const running = matches.find((r) => r.frontmatter.status === "running");
    if (running) {
      return (
        `Error: session ${args.resume} is still running (${running.path}, pid ${running.frontmatter.pid}); ` +
        `${runningRecordAdvice(running, machineId)}.`
      );
    }
    const latest = previous ?? latestRecord(matches);
    if (latest.frontmatter.agent === null) {
      return (
        `Error: session ${args.resume} predates agent-aware sessions and cannot be resumed; ` +
        "start a new session."
      );
    }
    if (latest.frontmatter.agent !== agent) {
      return (
        `Error: session ${args.resume} belongs to agent ${latest.frontmatter.agent}, but the ` +
        `selected agent is ${agent}.`
      );
    }
    const { resumesFromRecordedDirectory } = codingAgent(agent).launch;
    if (
      resumesFromRecordedDirectory === true &&
      !sameRealDirectory(latest.frontmatter.cwd, realCwd)
    ) {
      return (
        `Error: ${agent} session ${args.resume} must resume from its recorded directory ` +
        `${latest.frontmatter.cwd ?? "(missing; start a new session)"}.`
      );
    }
  }
  // Protocol runs only, against other protocol runs: they share the working tree, and
  // `alignfirst ticket --next` reserves no work-file prefix within a ticket.
  if (args.protocol !== undefined) {
    const active = records.filter(
      (r) => r.frontmatter.status === "running" && r.frontmatter.protocol !== null,
    );
    const sameWorktree = active.find((r) => r.frontmatter.cwd === realCwd);
    if (sameWorktree) return busyProtocolError(sameWorktree, "in this worktree", machineId);
    const sameTicket =
      ticket === undefined ? undefined : active.find((r) => r.frontmatter.ticket === ticket);
    if (sameTicket) return busyProtocolError(sameTicket, `on ticket ${ticket}`, machineId);
  }
  return;
}

function sameRealDirectory(recorded: string | null, realCwd: string): boolean {
  if (recorded === null) return false;
  try {
    return realpathSync(recorded) === realCwd;
  } catch {
    return false;
  }
}

function busyProtocolError(record: SessionRecord, scope: string, machineId: string): string {
  return (
    `Error: a ${record.frontmatter.protocol} protocol run is already active ${scope} ` +
    `(${record.path}, pid ${record.frontmatter.pid}); one protocol run at a time per worktree ` +
    `and per ticket; ${runningRecordAdvice(record, machineId)}.`
  );
}

function runningRecordAdvice(record: SessionRecord, machineId: string): string {
  return record.frontmatter.machineId === machineId
    ? "wait for it to finish"
    : "this record was written by another machine or before machine identities: check it on its machine, " +
        "or set its `status` by hand once the run has ended";
}

// The newest record of a non-empty list: a resumed session has one record per run.
function latestRecord(records: SessionRecord[]): SessionRecord {
  return [...records].sort((a, b) =>
    b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt),
  )[0];
}

function unknownResumeError(resume: string, records: SessionRecord[]): string {
  if (records.length === 0) {
    return `Error: unknown session id ${resume}; no session records exist.`;
  }
  const recent = [...records]
    .sort((a, b) => b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt))
    .slice(0, 5)
    .map(({ frontmatter: f }) => {
      return `  ${f.sessionId ?? "(no id)"}  ${f.status}  ${f.startedAt}  ticket ${f.ticket ?? "-"}`;
    });
  return `Error: unknown session id ${resume}. Known recent sessions:\n${recent.join("\n")}`;
}

// The effective ticket scopes the session file to `<ticket>/_sessions/`, lands in the
// frontmatter, and reaches the agent in the prompt. Exported for tests. Precedence: explicit
// `--ticket`, then the resumed session's records, then a `.plans/<ticket>/` path in the message.
export function resolveTicket(args: SessionArgs, records: SessionRecord[]): string | undefined {
  if (args.ticket !== undefined) return args.ticket;
  if (args.resume !== undefined) return inheritTicketFromResume(args.resume, records);
  if (args.message !== undefined) return inferTicketFromMessage(args.message);
  return;
}

// Latest record of the resumed session that carries a ticket — the resumed run keeps writing
// under the same ticket directory, and its frontmatter keeps the ticket for later resumes.
function inheritTicketFromResume(resume: string, records: SessionRecord[]): string | undefined {
  const ticketed = records.filter((r) => r.frontmatter.sessionId === resume);
  const latest = ticketed.sort((a, b) =>
    b.frontmatter.startedAt.localeCompare(a.frontmatter.startedAt),
  )[0];
  return latest?.frontmatter.ticket ?? undefined;
}

// A message like `Execute the plan: .plans/2/B2-plan.md` names its ticket. `_`-prefixed segments
// (e.g. `_sessions`) are not tickets; several distinct candidates mean the message is ambiguous.
function inferTicketFromMessage(message: string): string | undefined {
  const candidates = new Set<string>();
  for (const match of message.matchAll(/\.plans\/([A-Za-z0-9._-]+)\//g)) {
    const segment = match[1];
    if (!segment.startsWith("_") && isPathSafeTicket(segment)) candidates.add(segment);
  }
  if (candidates.size !== 1) return;
  return [...candidates][0];
}

// A null recorded model retains the native conversation's model; profile defaults are new-only.
function selectModel(
  args: SessionArgs,
  code: CodeConfig,
  previous: SessionRecord | undefined,
): string | undefined {
  if (args.model !== undefined) return args.model;
  if (args.resume === undefined) return code.defaultModel;
  const model = previous?.frontmatter.model ?? undefined;
  if (model === undefined) return;
  const models = resolveModels(code);
  if (models.length === 0) {
    throw new Error(`Error: retained session model is not accepted: ${NO_DECLARED_RESUME_MODEL}`);
  }
  if (model.trim() === "" || !models.includes(model)) {
    throw new Error(
      "Error: retained session model is not accepted by the selected profile; supply --model with an accepted replacement.",
    );
  }
  return model;
}

// A null recorded effort retains the native default; profile defaults are new-only. Claude and Codex
// apply a level to one invocation, so a resume passes the retained effort again.
function selectEffort(
  args: SessionArgs,
  code: CodeConfig,
  previous: SessionRecord | undefined,
): string | undefined {
  if (args.effort !== undefined) return args.effort;
  if (args.resume === undefined) return code.defaultEffort;
  const effort = previous?.frontmatter.effort ?? undefined;
  if (effort !== undefined && !resolveEfforts(code.harness, code.efforts).includes(effort)) {
    throw new Error(
      "Error: retained session effort is not accepted by the selected profile; supply --effort with an accepted replacement.",
    );
  }
  return effort;
}

interface FrontmatterInput {
  args: SessionArgs;
  role: RunRole;
  agent: CodingAgentId;
  profile: string | null;
  // The model name chosen by `selectModel`, before alias resolution.
  model: string | undefined;
  effort: string | undefined;
  // A resume without `--meta` keeps the key of its session.
  meta: string | undefined;
  now: Date;
  realCwd: string;
  ticket: string | undefined;
  machineId: string;
  assistant: AssistantLaunch | undefined;
  agentId: string | undefined;
  // The caller identity key of the launcher.
  owner: string | null;
}

function buildFrontmatter(input: FrontmatterInput): SessionFrontmatter {
  const { args, now, ticket, assistant } = input;
  return {
    status: "running",
    role: input.role,
    agent: input.agent,
    profile: input.profile,
    protocol: args.protocol ?? null,
    ticket: ticket ?? null,
    model: input.model ?? null,
    effort: input.effort ?? null,
    sessionId: args.resume ?? null,
    command: formatCommand(args, input.role),
    meta: input.meta ?? null,
    assistantId: assistant?.id ?? null,
    agentId: input.agentId ?? null,
    owner: input.owner,
    dispatcher: assistant?.dispatcher ?? false,
    pid: process.pid,
    pidStartTime: readPidStartTime(process.pid),
    machineId: input.machineId,
    cwd: input.realCwd,
    startedAt: now.toISOString(),
    endedAt: null,
    exitReason: null,
    limitResetsAt: null,
    contextTokens: null,
    contextCompacted: false,
    contextTokensError: null,
  };
}

function formatCommand(args: SessionArgs, role: RunRole): string {
  const parts = [
    "alignfirst",
    roleGroup(role),
    ...(args.resume === undefined ? ["new"] : ["resume", args.resume]),
  ];
  if (args.protocol !== undefined) parts.push("--protocol", args.protocol);
  if (args.ticket !== undefined) parts.push("--ticket", args.ticket);
  if (args.noTicket) parts.push("--no-ticket");
  if (args.catchup === true) parts.push("--catchup");
  if (args.model !== undefined) parts.push("--model", args.model);
  if (args.effort !== undefined) parts.push("--effort", args.effort);
  if (args.profile !== undefined) parts.push("--profile", JSON.stringify(args.profile));
  if (args.messageFile !== undefined) {
    parts.push("--message-file", JSON.stringify(args.messageFile));
  } else if (args.message !== undefined) {
    parts.push("--message", JSON.stringify(args.message));
  }
  if (args.meta !== undefined) parts.push("--meta", JSON.stringify(args.meta));
  if (args.quiet === true) parts.push("--quiet");
  return parts.join(" ");
}

export interface RunInput {
  role: RunRole;
  args: SessionArgs;
  code: CodeConfig;
  report: ConfigReport;
  ticket: string | undefined;
  dispatcher?: boolean;
  resumedOutsideSupervisor?: boolean;
  // The launcher makes the regular check. See `callerAwareness`.
  awareness: boolean;
  cwd: string;
  sessionFilePath: string;
  executableModel: string | undefined;
  effort: string | undefined;
  catchupContent?: string;
  contextContent?: string;
  // The command form the agent is told to run.
  form: string;
  // The caller's environment, for git.
  env: NodeJS.ProcessEnv;
}

export function buildRunConfig(input: RunInput): RunConfig {
  const { role, args, code, report } = input;
  return {
    role,
    executable: codingAgent(code.harness).executable,
    prompt: buildPrompt({
      role,
      protocol: args.protocol,
      ticket: input.ticket,
      message: args.message,
      newSession: args.resume === undefined,
      dispatcher: input.dispatcher,
      resumedOutsideSupervisor: input.resumedOutsideSupervisor,
      awareness: input.awareness,
      catchupContent: input.catchupContent,
      contextContent: input.contextContent,
      form: input.form,
      harness: code.harness,
    }),
    sessionFilePath: input.sessionFilePath,
    nativeContext: nativeContext(code),
    authenticationFailure: renderAuthenticationFailure(code, input.cwd),
    cwd: input.cwd,
    resume: args.resume,
    quiet: args.quiet,
    executableModel: input.executableModel,
    effort: input.effort,
    skipPermissions: code.skipPermissions,
    additionalDirectories: sandboxDirectories(code, report, { cwd: input.cwd, env: input.env }),
    env: code.childEnv,
  };
}

// Additional directories the agent needs to access outside the working directory.
// A commit writes to the git directory of a linked worktree, which some sandboxes hide.
function sandboxDirectories(code: CodeConfig, report: ConfigReport, ctx: GitContext): string[] {
  const { sandbox } = codingAgent(code.harness).launch;
  if (sandbox === undefined || code.skipPermissions) return [];
  const dirs = report.companion === null ? [] : [report.companion.dir];
  const linkedGitCommonDir =
    sandbox.linkedGitDirectory === true ? readLinkedGitCommonDir(ctx) : undefined;
  if (linkedGitCommonDir !== undefined) dirs.push(linkedGitCommonDir);
  return dirs;
}

// A registered companion becomes writable before its directory exists: create it for the agent.
function createMissingCompanion(report: ConfigReport) {
  const { companion } = report;
  if (companion === null || companion.exists) return;
  mkdirSync(companion.dir, { recursive: true });
}

/** Without a parsable settings file, the help has no profile to describe. */
function renderUnresolvedHelp(invalidFile: string, form: string): string {
  return `${HELP_TITLE}\n\n${renderCodeUsage(form)}The profile-dependent help is unavailable: ${invalidFile}.\n`;
}

function renderCodeUsage(form: string): string {
  return `Usage:
  ${form} code new --protocol <protocol> (--ticket <id> | --no-ticket) [--message "..."]
  ${form} code new --catchup --ticket <id> [--protocol <protocol>] [--message-file <path|->]
  ${form} code new --message "..."
  ${form} code resume <sessionId> [--protocol <protocol>] [--message "..."]
  ${form} code status (<session-file> | --ticket <id> | --no-ticket | --meta <key>) [--result]
  ${form} code quota [--profile <name>] [--refresh]
  ${form} code models [--profile <name>] [--refresh]
  ${form} code -h, --help

Commands:
  new                   Start a new session; prints its Session ID at the end.
  resume <sessionId>    Continue an existing session.
  status                Reconcile and show one agent run's durable status: the given file, or the
                        newest agent run of the ticket, of no-ticket work, or of the --meta key.
                        Includes contextTokens, the context-window occupancy the run ended on, and
                        contextCompacted. Does not start an agent. \`${form} assistant status\`
                        reads an assistant run.
  quota                 Show the native account limits of each enabled profile that has a quota
                        source, or of --profile. A reading, or its failure, is remembered for 15
                        minutes; --refresh reads again. Fails when a reading failed.
  models                Show the accepted model names of each enabled profile, or of --profile,
                        and the model each name selects in the remembered model list. --refresh
                        looks the lists up again first, and fails when a pattern has no single
                        match. A fixed selector is checked by the first launch.

`;
}

const HELP_TITLE = "alignfirst code — run a coding agent through AlignFirst protocols.";

function renderHelp(
  code: CodeConfig,
  models: readonly string[],
  efforts: readonly string[],
  { form, cwd, alignfirstHome }: CodeContext,
): string {
  const { harness: agent, profile, defaultModel, defaultEffort } = code;
  const { texts } = codingAgent(agent);
  const modelPolicy = describeModelPolicy(models);
  return `${HELP_TITLE}

${renderCodeUsage(form)}Options (status):
  --ticket <id>         Newest agent run of that ticket.
  --no-ticket           Newest agent run of no-ticket work.
  --meta <key>          Newest agent run tagged with \`--meta <key>\`, wherever it sits.
  --result              Append the terminal run's final Result block, when present, without the
                        transcript. Running sessions show status only; default is metadata only.

Options (new, resume):
  --quiet               Suppress the live transcript on stdout; keep all durable session output,
                        the initial Session file line, new Session ID, and failure diagnostics.
  --protocol <p>        One of: ${PROTOCOLS.join(", ")}.
  --ticket <id>         Ticket ID. \`new --protocol\` requires it or a side ticket through
                        --no-ticket.
  --no-ticket           Side ticket, for work without a ticket: reserves the next one through
                        \`${form} ticket --side\` and passes it to the agent. new only,
                        requires --protocol.
  --catchup             Load the ticket history before the message. new only.
  -m, --message "..."   Message to send. Required for spec/aad, or without protocol/catchup.
  --message-file <path> Read the message from a UTF-8 file, or stdin with -. Exclusive with -m.
  --model <model>       ${modelPolicy}. A new session defaults to
                        profile.defaultModel, else to the coding agent's default. A resume keeps the
                        session's model.
  --effort <level>      One of ${efforts.join(", ")}. A new session defaults to
                        profile.defaultEffort, else to the coding agent's default. A resume keeps the
                        session's effort.
  --meta "..."          Opaque handoff string, stored verbatim in the session file frontmatter
                        (\`meta:\`). The CLI never interprets it; a later reader of the session file
                        (e.g. the caller reporting the run's outcome) can use it. A resume keeps the
                        session's key.

Config (${alignfirstHomeLabel(alignfirstHome)}/settings.json):
  Unknown/obsolete keys are ignored with value-free warnings on stderr. An invalid value, or a
  profile with one, is ignored with a warning; a command that needs it fails, and so does an
  automatic selection while a profile is ignored. Duplicate defaults fail. Settings are never
  rewritten. Retired keys (platform, code.profile, profile agent, direct launch keys,
  code.defaultProfiles) have no effect.
  Effective profile: ${profile ?? "(built-in)"}; agent's harness: ${agent}.
  code.profiles         Complete named profiles, without inheritance.
                        harness (required): ${listOf(HARNESS_IDS, "or")}.
                        Other keys: defaultAgentProfile, disabled, default, configDir, env, unset,
                        defaultModel, models, modelAliases, modelFamilies, defaultEffort, efforts,
                        skipPermissions, quota.
  profile.defaultAgentProfile
                        The profile a session delegates to when this profile is the assistant's
                        profile; omitted means the profile itself. Followed once.
  profile.disabled      true hides the profile from the CLI; its shape is still validated.
  openclaw profile      Describes an OpenClaw assistant and launches nothing. It accepts only
                        harness, a required defaultAgentProfile and disabled. One at most.
  code.fallbackProfile  Used when the assistant has no profile and its harness has no built-in
                        defaults: openclaw, or an unrecognized harness.
  profile.configDir     Omit for ordinary setup: inherit the native directory variable unless
                        env/unset changes it; otherwise use native defaults. null deliberately
                        removes it for native-default mode. A string resolves and sets it,
                        even when naming the default path. ~/ uses the configured home;
                        relative paths use the settings directory. String/null conflicts with
                        the matching native variable in env/unset:
                        ${describeStorageVariables()}.
                        ${describeFixedStorages()}
  profile.quota         source: ${listOf([...QUOTA_SOURCE_IDS, "none"], "or")}. Enabled sources use the same
                        omitted/null/string rules, starting from the original caller env without
                        coding-profile overrides. Omitted native quota uses the coding environment;
                        ${describeExplicitQuota()} none accepts
                        no other recognized fields, including configDir: null.
  profile.default       Breaks a tie between several profiles matching the assistant's session;
                        at most one true per harness.
  --profile <name>      Override for new, resume, quota, models and help (also guide code).
  Selection             --profile > project registry > recorded named resume > the assistant
                        profile's defaultAgentProfile, or that profile itself > built-ins of a
                        ${listOf(CODING_AGENT_IDS, "or")} harness > code.fallbackProfile. A named reference
                        never falls through. The assistant's profile has the assistant's harness
                        (${ASSISTANT_HARNESS_VARIABLE}, else the detected coding agent, else openclaw
                        under OPENCLAW_SHELL=exec) and a configDir matching the session's native
                        directory variable: null an unset variable, a path the same directory,
                        omitted anything when no null or path profile matches. A historical
                        resume without a recorded profile uses the built-ins of the assistant's
                        harness unless a named selection replaces them.
  Model default         ${defaultModel ?? "native default"} (new only). Resume retains and validates its model.
                        A modelAliases name expands once.
  {latest}              In a model selector, the newest version in the model list of the model
                        memory. The list is refreshed daily, after an upgrade of the native CLI
                        or a change of its directory, and by \`code models --refresh\`.
  Effort default        ${defaultEffort ?? "native default"} (new only). Resume retains and validates its effort.

Native configuration: ${describeNativeStorage(code)}.
Login of the selected profile, for an agent run from this directory:

${renderLoginInstructions(code, cwd)}

Other environment values are omitted. A null reset changes directory routing only, not HOME, PATH
or API-key precedence. On macOS, setting Claude's default path can select different Keychain
credentials from an unset CLAUDE_CONFIG_DIR. Confirm the intended mode before changing existing
strings; no automatic settings rewrite, login or credential transfer occurs. OpenClaw deployments
require null/string selections for every coding profile and enabled explicit quota source.

Selected-agent permissions: ${texts.helpPermissions}
The project's companion directory is prepared before launch; pi uses ordinary OS access.${texts.helpNote === undefined ? "" : `\n${texts.helpNote}`}

${form} code runs a coding agent in the foreground and blocks until it finishes. The transcript
is durable in a session file under .plans/ or its companion; stdout also streams it unless --quiet.
Coding runs can be very long. The host owns background execution and completion delivery;
verify its capability before launch, use --quiet, and never detach the command. On completion,
retrieve status --result with the exact session-file path or a unique per-run --meta key.

See the \`code\` topic of \`${form} assistant guide\` for the full delegation guide.
`;
}

function describeModelPolicy(models: readonly string[]): string {
  if (models.length === 0) return "Not accepted: the profile declares no model";
  if (models.length === 1) return `Only ${models[0]}`;
  return `One of ${models.join(", ")}, biggest first`;
}

/** The native directory variable of each harness, such as `CODEX_HOME (codex)`. */
function describeStorageVariables(): string {
  return CODING_AGENT_IDS.flatMap((id) => {
    const variable = storageVariable(codingAgent(id));
    return variable === undefined ? [] : [`${variable} (${id})`];
  }).join(", ");
}

/** The harnesses that reject `configDir`, one sentence each. */
function describeFixedStorages(): string {
  return CODING_AGENT_IDS.flatMap((id) => {
    const { nativeStorage } = codingAgent(id);
    return "reason" in nativeStorage ? [`${id} rejects configDir: ${nativeStorage.reason}.`] : [];
  }).join(" ");
}

/** The harnesses without a native quota, one sentence each. */
function describeExplicitQuota(): string {
  return CODING_AGENT_IDS.filter((id) => !isQuotaSource(id))
    .map((id) => `${id} requires an explicit source or none.`)
    .join(" ");
}
