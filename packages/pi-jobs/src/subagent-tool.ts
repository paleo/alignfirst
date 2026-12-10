import {
  type AgentToolResult,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";
import type { JobRegistry } from "./jobs.js";
import type { PiInvocation } from "./pi-process.js";
import { renderSubagentCall, renderSubagentResult } from "./render.js";
import {
  OutputSchema,
  Parameters,
  pausedRun,
  prepareAssignment,
  runAssignment,
  type SubagentResult,
  type SubagentRun,
  startedRun,
} from "./run.js";

export interface SubagentHost {
  // Throws while a lifecycle cleanup is in progress or incomplete.
  registry: (ctx: ExtensionContext) => JobRegistry;
  // The cwd whose project trust the session start established.
  trustedProject: () => string | undefined;
  invocation?: () => Promise<PiInvocation>;
}

export function registerSubagentTool(pi: ExtensionAPI, host: SubagentHost): void {
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Delegate one isolated Pi assignment per call. Children share files, not the parent " +
      "conversation. Omitted agent selects the bundled default profile. Project profiles require " +
      "explicit trusted scope. By default the call waits for the child and returns its answer; " +
      "several calls in one message run in parallel. With background: true, the call returns a " +
      "job handle once the child has started, so you can continue other work; the child ends with " +
      "a completion notice, and the background tool's status, output, wait and stop actions apply " +
      "to the handle. At most four children run at once, foreground and background together: a " +
      "further foreground call queues, a further background call is refused. A child keeps " +
      "running while its own background jobs run, and resumes when they end. After ten such " +
      "wake turns it pauses with status paused: a foreground call then returns the id and the " +
      "latest answer, and the child stays behind as a background job; the background tool's " +
      "continue grants more turns, steer sends it a message, stop ends it. Do not detach work " +
      "or launch daemons. The result is at most 50 KiB; request an explicit project file for " +
      "larger deliverables.",
    parameters: Parameters,
    outputSchema: OutputSchema,
    async execute(
      _id,
      params,
      signal,
      onUpdate,
      ctx,
    ): Promise<AgentToolResult<SubagentResult | undefined>> {
      const registry = host.registry(ctx);
      const assignment = prepareAssignment(params, {
        cwd: ctx.cwd,
        model: ctx.model === undefined ? undefined : `${ctx.model.provider}/${ctx.model.id}`,
        thinking: ctx.thinkingLevel,
        trusted:
          params.agentScope === undefined || params.agentScope === "user"
            ? ctx.isProjectTrusted()
            : projectTrustEstablished(ctx, host.trustedProject()),
      });
      const launch = registry.child(
        {
          cwd: assignment.cwd,
          task: assignment.task,
          agent: assignment.profile.name,
          model: assignment.model,
          background: params.background === true,
          async run(options) {
            const run = await runAssignment(assignment, {
              ...options,
              invocation: host.invocation,
            });
            if (options.active()) {
              for (const { provider, model, usage } of run.modelUsage)
                pi.appendUsage({ kind: "subagent", provider, model, usage, note: run.data.agent });
            }
            return run;
          },
        },
        signal,
        () =>
          onUpdate?.({
            content: [{ type: "text", text: "Waiting for a free subagent slot." }],
            details: undefined,
          }),
      );
      if (params.background !== true) {
        // A paused child continues as a background job.
        const paused = launch.paused.then((answer) => pausedRun(assignment, launch.job.id, answer));
        return toolResult(await Promise.race([launch.ended, paused]));
      }
      // A run that ends before the child has started is a failed launch.
      const ended = await Promise.race([launch.started.then(() => undefined), launch.ended]);
      return toolResult(ended ?? startedRun(assignment, launch.job.id));
    },
    renderCall: renderSubagentCall,
    renderResult: (result, { expanded }) => renderSubagentResult(result, expanded),
  });
}

function projectTrustEstablished(ctx: ExtensionContext, trustedProject?: string): boolean {
  if (!ctx.isProjectTrusted()) return false;
  // Pi auto-trusts bare .pi/agents. Only the startup snapshot may certify host-gated resources;
  // creating a settings file during a turn must not manufacture trust.
  return trustedProject === ctx.cwd || new ProjectTrustStore(getAgentDir()).get(ctx.cwd) === true;
}

function toolResult(run: SubagentRun): AgentToolResult<SubagentResult> {
  return {
    content: [{ type: "text", text: run.text }],
    details: run.data,
    structuredContent: run.data,
    isError: run.isError,
  };
}
