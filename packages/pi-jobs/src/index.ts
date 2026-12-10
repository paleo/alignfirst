import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type AgentToolResult,
  type ExtensionAPI,
  type ExtensionContext,
  getShellConfig,
  hasTrustRequiringProjectResources,
} from "@earendil-works/pi-coding-agent";
import {
  type BackgroundResult,
  executeAction,
  OutputSchema,
  Parameters,
  validateInput,
} from "./background-tool.js";
import { type CompletionGuard, createCompletionGuard } from "./completion.js";
import { createRegistry, type JobRegistry, type RegistryOptions } from "./jobs.js";
import type { PiInvocation } from "./pi-process.js";
import { renderCall, renderNotice, renderResult } from "./render.js";
import { registerSubagentTool } from "./subagent-tool.js";

export interface JobsOptions {
  launch?: RegistryOptions["launch"];
  beforeAcknowledge?: RegistryOptions["beforeAcknowledge"];
  invocation?: () => Promise<PiInvocation>;
}

interface SessionWork {
  registry: JobRegistry;
  completion: CompletionGuard;
}

export default function jobs(pi: ExtensionAPI): void {
  registerJobs(pi);
}

export function registerJobs(pi: ExtensionAPI, options: JobsOptions = {}): void {
  const harness = process.env.PI_JOBS_HARNESS === "1";
  let work: SessionWork | undefined;
  let runtimeId: string | undefined;
  let generation = 0;
  let replacing = false;
  let trustedProject: string | undefined;
  const unresolved = new Set<JobRegistry>();
  let shownStatus: string | undefined;
  const showStatus = (ctx: ExtensionContext, text: string | undefined) => {
    if (text === shownStatus) return;
    shownStatus = text;
    ctx.ui.setStatus("jobs", text);
  };
  const initialize = (ctx: ExtensionContext) => {
    if (replacing)
      throw new Error("Lifecycle cleanup is in progress or incomplete; launch refused.");
    if (work) return work;
    runtimeId ??= randomUUID();
    const changed = () => showStatus(ctx, statusText(registry, harness));
    const registry = createRegistry({
      launch: options.launch,
      beforeAcknowledge: options.beforeAcknowledge,
      origin: { sessionId: ctx.sessionManager.getSessionId(), runtimeId, generation },
      completed: (job) => completion.complete(job),
      changed,
    });
    const completion = createCompletionGuard(pi, registry, ctx, { harness, changed });
    work = { registry, completion };
    return work;
  };
  const retire = async (ctx: ExtensionContext) => {
    showStatus(ctx, undefined);
    replacing = true;
    if (work) unresolved.add(work.registry);
    work = undefined;
    const results = await Promise.allSettled(
      [...unresolved].map(async (registry) => {
        await registry.retire();
        unresolved.delete(registry);
      }),
    );
    if (results.some((result) => result.status === "rejected")) {
      throw new AggregateError(results, "Lifecycle cleanup incomplete; new launches refused.");
    }
  };
  pi.on("session_start", async (_event, ctx) => {
    const trusted = ctx.isProjectTrusted() && hasTrustRequiringProjectResources(ctx.cwd);
    trustedProject = trusted ? ctx.cwd : undefined;
    if (work || unresolved.size > 0) await retire(ctx);
    replacing = false;
    initialize(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => retire(ctx));
  pi.on("session_before_tree", () => {
    work?.completion.protect();
  });
  pi.on("session_tree", async (event, ctx) => {
    if (event.newLeafId === event.oldLeafId) return;
    const cleanup = retire(ctx);
    ++generation;
    await cleanup;
    replacing = false;
    initialize(ctx);
  });
  pi.on("session_before_compact", (event) => {
    if (event.reason === "manual") work?.completion.protect();
  });
  pi.on("before_agent_start", (event, ctx) => {
    const current = initialize(ctx);
    const message = event.messageType === "user" ? current.completion.recover() : undefined;
    if (message) return { message };
  });
  pi.on("agent_start", () => {
    work?.completion.started();
  });
  pi.on("agent_settled", (event) => {
    work?.completion.settled(event.aborted);
  });
  pi.registerMessageRenderer("background-completion", renderNotice);
  pi.registerTool({
    name: "background",
    label: "Background",
    description:
      "Run attached, non-interactive shell commands without waiting for completion, and manage " +
      "the jobs of both kinds: shell jobs started here and subagents started with background: " +
      "true. Actions: start, list, status, output, stop, clear, wait, continue, steer. A shell " +
      "job has closed stdin and no default timeout. Never use nohup, daemonization or " +
      "detachment to outlive this owner. Eight live shell jobs and 32 retained records of both " +
      "kinds; clear terminal records to free capacity. Shell output is ephemeral: 1 MiB " +
      "retained, reads default 16 KiB/max 50 KiB. The output of a subagent job is its latest answer. " +
      "Completion requests a turn once Pi is idle; protected compaction/tree may wait for a " +
      "later user turn. Validate notice handles with status before acting. " +
      "In a persistent session, end the turn after a launch and rely on the notice. " +
      "wait blocks until the jobs end, or the first with any, up to optional timeoutSeconds; " +
      "use it when results are needed within the turn, as in one-shot Pi. " +
      "Without ids, wait also returns jobs that ended during this run and were not yet notified, " +
      "and skips shell jobs started with unref: true, such as a dev server. " +
      "Pass ids for specific outcomes. A job reported by wait sends no notice. " +
      "A subagent keeps running while its own jobs run. After ten wake turns with work still " +
      "held, it pauses: status paused, with a notice like an end, and output returns its latest " +
      "answer. continue grants it more wake turns (turns, default 10); steer sends a message to " +
      "a running or paused subagent and starts a turn when it is idle, a paused one resuming " +
      "without wake turns; stop ends it.",
    parameters: Parameters,
    outputSchema: OutputSchema,
    async execute(_id, input, signal, _onUpdate, ctx): Promise<AgentToolResult<BackgroundResult>> {
      validateInput(input);
      const current = initialize(ctx);
      const data = await executeAction(input, current.registry, ctx, signal, (request) => {
        const configured = pi.getSettings().shellPath;
        const shell = getShellConfig(
          configured?.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured,
        );
        return current.registry.start(
          request,
          {
            cwd: ctx.cwd,
            shell: shell.shell,
            args: shell.args,
            env: launchEnvironment(ctx),
          },
          signal,
        );
      });
      if (!current.registry.active())
        throw new Error("Background owner retired before returning result.");
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
        details: data,
        structuredContent: data,
      };
    },
    renderCall,
    renderResult: (result, { expanded }, _theme, { isError }) =>
      renderResult(result, expanded, isError),
  });
  registerSubagentTool(pi, {
    registry: (ctx) => initialize(ctx).registry,
    trustedProject: () => trustedProject,
    invocation: options.invocation,
  });
}

// Under a harness, the status is the record of the harness protocol, zero included.
function statusText(registry: JobRegistry, harness: boolean): string | undefined {
  if (harness) return JSON.stringify(registry.counts());
  const count = registry.list().filter((job) => job.status === "running").length;
  return count === 0 ? undefined : `${count} ${count === 1 ? "job" : "jobs"} running`;
}

function launchEnvironment(ctx: ExtensionContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AI_AGENT: "pi", PI_CODING_AGENT: "true" };
  for (const key of [
    "PI_JOBS_HARNESS",
    "PI_SESSION_ID",
    "PI_SESSION_FILE",
    "PI_PROVIDER",
    "PI_MODEL",
    "PI_REASONING_LEVEL",
  ])
    delete env[key];
  env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
  const file = ctx.sessionManager.getSessionFile();
  if (file !== undefined) env.PI_SESSION_FILE = file;
  if (ctx.model !== undefined) {
    env.PI_PROVIDER = ctx.model.provider;
    env.PI_MODEL = ctx.model.id;
  }
  if (ctx.thinkingLevel !== undefined) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
  return env;
}
