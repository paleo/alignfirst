import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type AgentToolResult,
  type ExtensionAPI,
  type ExtensionContext,
  getShellConfig,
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
import { renderCall, renderNotice, renderResult } from "./render.js";
import { registerSubagent } from "./subagent-tool.js";

export interface BackgroundOptions {
  launch?: RegistryOptions["launch"];
  beforeAcknowledge?: RegistryOptions["beforeAcknowledge"];
}

interface SessionWork {
  registry: JobRegistry;
  completion: CompletionGuard;
}

export default function jobs(pi: ExtensionAPI): void {
  registerBackground(pi);
  registerSubagent(pi);
}

export function registerBackground(pi: ExtensionAPI, options: BackgroundOptions = {}): void {
  let work: SessionWork | undefined;
  let runtimeId: string | undefined;
  let generation = 0;
  let replacing = false;
  const unresolved = new Set<JobRegistry>();
  const initialize = (ctx: ExtensionContext) => {
    if (replacing) throw new Error("Background lifecycle cleanup is in progress or incomplete.");
    if (work) return work;
    runtimeId ??= randomUUID();
    const registry = createRegistry({
      ...options,
      origin: { sessionId: ctx.sessionManager.getSessionId(), runtimeId, generation },
      completed: (job) => completion.complete(job),
      changed: () => showRunning(ctx, registry),
    });
    const completion = createCompletionGuard(pi, registry, ctx);
    work = { registry, completion };
    return work;
  };
  const retire = async (ctx: ExtensionContext) => {
    ctx.ui.setStatus("background", undefined);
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
      throw new AggregateError(
        results,
        "Background lifecycle cleanup incomplete; new launches refused.",
      );
    }
  };
  pi.on("session_start", async (_event, ctx) => {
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
      "Run attached, non-interactive shell commands without waiting for completion. " +
      "Actions: start, list, status, output, stop, clear, wait. Closed stdin; no default timeout. " +
      "Never use nohup, daemonization or detachment to outlive this owner. " +
      "Eight live jobs and 32 retained records; clear terminal records to free capacity. " +
      "Output is ephemeral: 1 MiB retained, reads default 16 KiB/max 50 KiB. " +
      "Completion requests a turn once Pi is idle; protected compaction/tree may wait for a " +
      "later user turn. Validate notice handles with status before acting. " +
      "In a persistent session, end the turn after a launch and rely on the notice. " +
      "wait blocks until the jobs end, or the first with any, up to optional timeoutSeconds; " +
      "use it when results are needed within the turn, as in one-shot Pi. " +
      "Without ids, wait also returns jobs that ended during this run and were not yet notified. " +
      "Pass ids for specific outcomes. A job reported by wait sends no notice.",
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
}

function showRunning(ctx: ExtensionContext, registry: JobRegistry): void {
  const count = registry.list().filter((job) => job.status === "running").length;
  const text = count === 0 ? undefined : `${count} ${count === 1 ? "job" : "jobs"} running`;
  ctx.ui.setStatus("background", text);
}

function launchEnvironment(ctx: ExtensionContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AI_AGENT: "pi", PI_CODING_AGENT: "true" };
  for (const key of [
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
