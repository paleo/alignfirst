import { randomBytes } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

import { canonicalPath, type GitContext } from "@alignfirst/workspace/git";

import { openActivity } from "../activity.js";
import { callerAwareness } from "../assistant/caller-awareness.js";
import {
  assistantIdentityKey,
  isAssistantIdentityKey,
  resolveCallerIdentity,
} from "../caller-identity.js";
import type { ConfigReport } from "../commands/config.js";
import { runContext } from "../commands/context.js";
import { checkEffectivePlans } from "../commands/plans.js";
import { openTicket, renderTicketCatchup } from "../commands/ticket.js";
import type { CommandContext, Output } from "../context.js";
import { errorMessage } from "../errors.js";
import { displayPath } from "../format.js";
import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import type { RunConfig } from "../harness/agent-adapter.js";
import { type CodingAgentId, codingAgent } from "../harness/registry.js";
import { readMessageInput } from "../message-input.js";
import { assertPlansGate } from "../plans/layout.js";
import { reserveSideTicket as reserveSideTicketDir } from "../plans/ticket.js";
import { readPidStartTime } from "../process-probe.js";
import { type ItemName, layoutOf } from "../project-layout.js";
import { assistantSettingsOf } from "../settings.js";
import {
  isPathSafeTicket,
  NO_DECLARED_RESUME_MODEL,
  type SessionArgs,
  validateSessionArgs,
} from "./code-args.js";
import { type AssistantLaunch, type CodeConfig, resolveCodeConfig } from "./code-config.js";
import {
  type CodeContext,
  describeRole,
  readReport,
  type RoleContext,
  type SessionTree,
  sessionTreeOf,
} from "./code-context.js";
import { resolveEfforts } from "./efforts.js";
import { checkLaunchGuards, latestRecord, unknownResumeError } from "./launch-guards.js";
import { readLinkedGitCommonDir } from "./linked-worktree.js";
import { renderAuthenticationFailure } from "./login.js";
import { describeModelFailure } from "./model-failure.js";
import { expandBuiltInAlias, expandModelAlias, resolveModels } from "./models.js";
import { modelDiscoveryContext, nativeContext } from "./native-context.js";
import { buildPrompt } from "./prompt.js";
import { runAgent } from "./run-agent.js";
import { type RunRole, roleGroup } from "./run-role.js";
import {
  applyCompletion,
  completedSessionPath,
  createSessionFile,
  listSessionRecords,
  type SessionFrontmatter,
  type SessionRecord,
} from "./session-file.js";

// Distinct from 1 (ordinary run failure) so a script can branch on an auth failure that needs an
// operator re-login rather than a retry.
const EXIT_AUTH_REQUIRED = 2;

// Items the agent would not find in the repository: a new session gets `alignfirst context`.
const CONTEXT_COMPANION_ITEMS: readonly ItemName[] = [
  "alignfirst",
  ".alignfirst-instructions",
  "docs",
  ".plans",
];

/** What the dispatcher supervisor imposes on a run of the engine. No argument and no variable sets it. */
export interface SupervisedLaunch {
  dispatcherId: string;
  /** A turn of the dispatcher itself. Otherwise an assistant on a ticket, owned by the dispatcher. */
  turn: boolean;
}

export async function launchSession(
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

export function loadMessage(args: SessionArgs, cwd: string): void {
  args.message = readMessageInput(cwd, args.message, args.messageFile);
}

export interface PreparedLaunch {
  code: CodeConfig;
  report: ConfigReport;
  resumed: ResumedState | undefined;
  // Set for the role `assistant`.
  assistant: AssistantLaunch | undefined;
  // Set for the role `agent`.
  agentId: string | undefined;
}

// The checks of a launch that write nothing. The message is loaded.
export function prepareLaunch(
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

export interface SessionState {
  tree: SessionTree;
  allRecords: SessionRecord[];
}

export interface ResumedState extends SessionState {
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
export function launchTicket(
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

// A null recorded model retains the native conversation's model; profile defaults are new-only.
export function selectModel(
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

// The caller identity key of the launcher. The dispatcher owns the assistants its supervisor starts.
function ownerOf(ctx: CodeContext, supervised: SupervisedLaunch | undefined): string | null {
  if (supervised?.turn === false) return assistantIdentityKey(supervised.dispatcherId);
  return resolveCallerIdentity(ctx.env)?.key ?? null;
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

// Keep arbitrary provider output (which may contain credentials) in the durable file.
function failureDiagnostic(agent: CodingAgentId, result: string): string {
  if (result.includes("ENOENT"))
    return `${agent} could not start; check its installation and PATH.`;
  if (result.includes("Could not send prompt:")) {
    return `Could not send the prompt to ${agent}; inspect the session file before retrying.`;
  }
  return `${agent} run failed; inspect the session file for the failure details.`;
}
