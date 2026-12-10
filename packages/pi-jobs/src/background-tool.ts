import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import {
  type JobMetadata,
  type JobRegistry,
  jobMetadata,
  type StartInput,
  type SubagentJob,
} from "./jobs.js";
import type { OutputSnapshot } from "./output-buffer.js";
import { latestAnswer } from "./run.js";

const Handle = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

export const Parameters = Type.Union([
  Type.Object(
    {
      action: Type.Literal("start"),
      command: Type.String({ minLength: 1, maxLength: 65536 }),
      cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
      label: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
      unref: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  Type.Object({ action: Type.Literal("list") }, { additionalProperties: false }),
  handleAction("status"),
  handleAction("stop"),
  handleAction("clear"),
  Type.Object(
    {
      action: Type.Literal("output"),
      id: Handle,
      maxBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 51200 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("wait"),
      ids: Type.Optional(Type.Array(Handle, { minItems: 1, maxItems: 32 })),
      any: Type.Optional(Type.Boolean()),
      timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86400 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("continue"),
      id: Handle,
      turns: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("steer"),
      id: Handle,
      message: Type.String({ minLength: 1, maxLength: 65536 }),
    },
    { additionalProperties: false },
  ),
]);

const JobSchema = Type.Object(
  {
    id: Type.String(),
    kind: Type.Union([Type.Literal("shell"), Type.Literal("subagent")]),
    status: Type.Union([
      Type.Literal("running"),
      Type.Literal("paused"),
      Type.Literal("succeeded"),
      Type.Literal("failed"),
      Type.Literal("cancelled"),
    ]),
    cwd: Type.String(),
    label: Type.Optional(Type.String()),
    startedAt: Type.String(),
    finishedAt: Type.Optional(Type.String()),
    exitCode: Type.Optional(Type.Integer()),
    signal: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
    // Shell jobs.
    command: Type.Optional(Type.String()),
    unref: Type.Optional(Type.Literal(true)),
    outputBytes: Type.Optional(Type.Number()),
    retainedBytes: Type.Optional(Type.Number()),
    truncated: Type.Optional(Type.Boolean()),
    // Subagent jobs.
    agent: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const OutputSchema = Type.Union([
  Type.Object(
    { action: Type.Literal("list"), jobs: Type.Array(JobSchema, { maxItems: 32 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("clear"), id: Type.String(), cleared: Type.Literal(true) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal("start"),
        Type.Literal("status"),
        Type.Literal("stop"),
        Type.Literal("continue"),
        Type.Literal("steer"),
      ]),
      job: JobSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("output"),
      job: JobSchema,
      output: Type.String(),
      returnedBytes: Type.Number(),
      outputBytes: Type.Number(),
      retainedBytes: Type.Number(),
      truncated: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("wait"),
      jobs: Type.Array(JobSchema, { maxItems: 32 }),
      running: Type.Array(JobSchema, { maxItems: 32 }),
      timedOut: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
]);

export type BackgroundInput = Static<typeof Parameters>;
export type BackgroundResult = Static<typeof OutputSchema>;

function handleAction<T extends string>(action: T) {
  return Type.Object({ action: Type.Literal(action), id: Handle }, { additionalProperties: false });
}

export function validateInput(input: unknown): asserts input is BackgroundInput {
  if (!Value.Check(Parameters, input))
    throw new Error("Invalid background action or fields; inspect the tool schema.");
  if (
    "command" in input &&
    (input.command.trim() === "" ||
      Buffer.byteLength(input.command) > 65536 ||
      input.command.includes("\0"))
  ) {
    throw new Error("command must be nonblank, NUL-free, and at most 64 KiB.");
  }
  if (
    "message" in input &&
    (input.message.trim() === "" || Buffer.byteLength(input.message) > 65536)
  )
    throw new Error("message must be nonblank and at most 64 KiB.");
  for (const key of ["cwd", "label"] as const) {
    if (!(key in input)) continue;
    const value =
      key === "cwd" && "cwd" in input ? input.cwd : "label" in input ? input.label : undefined;
    if (
      typeof value === "string" &&
      (value.trim() === "" ||
        value.includes("\0") ||
        Buffer.byteLength(value) > (key === "cwd" ? 4096 : 256))
    ) {
      throw new Error(
        `${key} must be nonblank, NUL-free, and at most ${key === "cwd" ? 4096 : 256} bytes.`,
      );
    }
  }
}

export async function executeAction(
  input: BackgroundInput,
  registry: JobRegistry,
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
  start: (input: StartInput) => Promise<JobMetadata>,
): Promise<BackgroundResult> {
  validateInput(input);
  if (input.action === "start" && "command" in input)
    return { action: "start", job: await start(input) };
  if (input.action === "list") return { action: "list", jobs: registry.list() };
  if (input.action === "wait") return { action: "wait", ...(await registry.wait(input, signal)) };
  if (!("id" in input)) throw new Error("Background action requires a handle.");
  if (input.action === "stop") return { action: "stop", job: await registry.stop(input.id) };
  if (input.action === "clear") {
    await registry.clear(input.id);
    return { action: "clear", id: input.id, cleared: true };
  }
  if (input.action === "continue") {
    const turns = "turns" in input ? input.turns : undefined;
    return { action: "continue", job: registry.continue(input.id, turns ?? 10) };
  }
  if (input.action === "steer" && "message" in input)
    return { action: "steer", job: await registry.steer(input.id, input.message, signal) };
  const job = registry.get(input.id);
  if (input.action === "status") return { action: "status", job: jobMetadata(job) };
  if (input.action !== "output") throw new Error("Unknown background action.");
  const snapshot =
    job.kind === "subagent"
      ? childOutput(job)
      : job.output.read(
          "maxBytes" in input && typeof input.maxBytes === "number" ? input.maxBytes : 16384,
        );
  if (!registry.active() || ctx.sessionManager.getSessionId() !== registry.origin.sessionId) {
    throw new Error("Background owner retired during output retrieval.");
  }
  return { action: "output", job: jobMetadata(job), ...snapshot };
}

// The answer is already bounded, so it is returned whole. A live child reports its latest answer.
function childOutput(job: SubagentJob): OutputSnapshot {
  const answer =
    job.result === undefined
      ? latestAnswer(job.control?.answer() ?? { output: "", truncated: false })
      : { text: job.result.text, truncated: job.result.data.truncated };
  const bytes = Buffer.byteLength(answer.text);
  return {
    output: answer.text,
    returnedBytes: bytes,
    outputBytes: bytes,
    retainedBytes: bytes,
    truncated: answer.truncated,
  };
}
