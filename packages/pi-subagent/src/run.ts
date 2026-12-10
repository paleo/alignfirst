import { resolve } from "node:path";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { discoverAgents } from "./agents.js";
import { bounded, emptyUsage, type ModelUsage } from "./json-output.js";
import { type PiAssignment, type PiOutcome, type PiProcessOptions, runPi } from "./pi-process.js";

const NonBlank = Type.String({ pattern: "\\S" });
const Thinking = Type.Union(
  ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => Type.Literal(level)),
);
export const Parameters = Type.Object(
  {
    task: NonBlank,
    agent: Type.Optional(NonBlank),
    cwd: Type.Optional(NonBlank),
    model: Type.Optional(NonBlank),
    thinking: Type.Optional(Thinking),
    agentScope: Type.Optional(
      Type.Union([Type.Literal("user"), Type.Literal("project"), Type.Literal("both")]),
    ),
  },
  { additionalProperties: false },
);
const UsageSchema = Type.Object({
  input: Type.Number(),
  output: Type.Number(),
  cacheRead: Type.Number(),
  cacheWrite: Type.Number(),
  totalTokens: Type.Number(),
  cacheWrite1h: Type.Optional(Type.Number()),
  reasoning: Type.Optional(Type.Number()),
  cost: Type.Object({
    input: Type.Number(),
    output: Type.Number(),
    cacheRead: Type.Number(),
    cacheWrite: Type.Number(),
    total: Type.Number(),
  }),
});
export const OutputSchema = Type.Object({
  agent: Type.String(),
  agentSource: Type.Union([Type.Literal("bundled"), Type.Literal("user"), Type.Literal("project")]),
  cwd: Type.String(),
  model: Type.Optional(Type.String()),
  thinking: Type.Optional(Type.String()),
  status: Type.Union([
    Type.Literal("succeeded"),
    Type.Literal("failed"),
    Type.Literal("cancelled"),
  ]),
  exitCode: Type.Optional(Type.Number()),
  signal: Type.Optional(Type.String()),
  output: Type.String(),
  truncated: Type.Boolean(),
  error: Type.Optional(Type.String()),
  usage: UsageSchema,
});

export type SubagentResult = Static<typeof OutputSchema>;

export interface DispatchContext extends PiProcessOptions {
  cwd: string;
  model?: string;
  thinking?: string;
  trusted: boolean;
  agentDir?: string;
  runner?: (assignment: PiAssignment, options: PiProcessOptions) => Promise<PiOutcome>;
}

export interface DispatchResult {
  data: SubagentResult;
  text: string;
  isError: boolean;
  modelUsage: ModelUsage[];
}

export async function dispatch(input: unknown, context: DispatchContext): Promise<DispatchResult> {
  if (!Value.Check(Parameters, input))
    throw new Error(
      "Invalid subagent parameters. Provide one nonblank task; optional fields must be nonblank and known.",
    );
  const profile = discoverAgents({
    cwd: context.cwd,
    trusted: context.trusted,
    scope: input.agentScope ?? "user",
    agentDir: context.agentDir,
  })(input.agent ?? "worker");
  const assignment: PiAssignment = {
    profile,
    task: input.task,
    cwd: resolve(context.cwd, input.cwd ?? "."),
    model: input.model ?? profile.model ?? context.model,
    thinking: input.thinking ?? context.thinking,
  };
  checkMetadataSize(profile.name, assignment);
  const outcome = await run(assignment, context);
  const output = bounded(outcome.output, 40 * 1024);
  const error = outcome.error === undefined ? undefined : bounded(outcome.error, 8 * 1024);
  return {
    data: {
      agent: profile.name,
      agentSource: profile.source,
      cwd: assignment.cwd,
      model: assignment.model,
      thinking: assignment.thinking,
      status: outcome.status,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      output: output.text,
      truncated: outcome.truncated || output.truncated || error?.truncated === true,
      error: error?.text,
      usage: outcome.usage,
    },
    text: error === undefined ? output.text : `${output.text}\n${error.text}`,
    isError: outcome.status !== "succeeded",
    modelUsage: outcome.modelUsage,
  };
}

// The result echoes this metadata, so it stays bounded even when the launch fails.
function checkMetadataSize(agent: string, { cwd, model, thinking }: PiAssignment): void {
  if (Buffer.byteLength(JSON.stringify({ agent, cwd, model, thinking })) > 8 * 1024)
    throw new Error("Subagent metadata exceeds 8 KiB. Shorten the cwd, model or agent name.");
}

async function run(assignment: PiAssignment, context: DispatchContext): Promise<PiOutcome> {
  if (context.signal.aborted || !context.active())
    return notLaunched("cancelled", "Cancelled before dispatch.");
  try {
    return await (context.runner ?? runPi)(assignment, context);
  } catch (error) {
    return notLaunched("failed", error instanceof Error ? error.message : String(error));
  }
}

function notLaunched(status: PiOutcome["status"], error: string): PiOutcome {
  return { status, output: "", truncated: false, usage: emptyUsage(), modelUsage: [], error };
}
