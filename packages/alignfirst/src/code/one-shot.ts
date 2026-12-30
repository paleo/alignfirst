import { reportDirectory } from "../commands/config.js";
import type { CommandContext, Output } from "../context.js";
import { HARNESS_ADAPTERS } from "../harness/adapters.js";
import type { RunConfig } from "../harness/agent-adapter.js";
import { codingAgent } from "../harness/registry.js";
import { createMemory, type Memory } from "../store/memory.js";
import { assistantSettingsOf, type ProfileChoice } from "../settings.js";
import { type CodeConfig, resolveCodeConfig } from "./code-config.js";
import { renderAuthenticationFailure } from "./login.js";
import { createExecutableModelResolver } from "./model-resolution.js";
import {
  expandBuiltInAlias,
  expandModelAlias,
  NO_DECLARED_MODEL,
  resolveModels,
} from "./models.js";
import { modelDiscoveryContext, nativeContext } from "./native-context.js";
import { type RunResult, runAgent } from "./run-agent.js";

const DISCARDED_OUTPUT: Output = { write: () => {} };

export interface OneShotRequest {
  // The directory the agent runs from.
  cwd: string;
  prompt: string;
  profile: OneShotProfile;
  // Aborting stops the run, which then fails.
  signal?: AbortSignal;
  // The caller handles the termination signals of its process, and aborts `signal` on them.
  // Absent: the run handles them, and exits the process.
  callerHandlesSignals?: boolean;
}

export interface OneShotProfile {
  code: CodeConfig;
  // A name the profile accepts, or none: the agent then runs its native default.
  model: string | undefined;
}

// A choice with the names of its two values in errors, such as `--judge-profile`.
export interface LabeledChoice extends ProfileChoice {
  labels: { profile: string; model: string };
}

// Runs one prompt with the fewest tools the profile's harness allows, without a session file or an
// activity record. Returns the agent's final response. Throws when the run fails.
export async function runOneShot(ctx: CommandContext, request: OneShotRequest): Promise<string> {
  const result = await runOneShotAgent(ctx, request);
  if (result.status === "failed") throw new Error(result.result);
  return result.result;
}

// As `runOneShot`, for a caller that reads why the run failed.
export async function runOneShotAgent(
  ctx: CommandContext,
  request: OneShotRequest,
): Promise<RunResult> {
  const { code, model } = request.profile;
  const memory = createMemory(ctx.alignfirstHome);
  try {
    const config: RunConfig = {
      role: "agent",
      executable: codingAgent(code.harness).executable,
      prompt: request.prompt,
      nativeContext: nativeContext(code),
      authenticationFailure: renderAuthenticationFailure(code, request.cwd),
      cwd: request.cwd,
      quiet: true,
      executableModel: await resolveExecutableModel(ctx, memory, code, model, request.cwd),
      effort: code.defaultEffort,
      skipPermissions: false,
      restrictTools: true,
      signal: request.signal,
      callerHandlesSignals: request.callerHandlesSignals,
      additionalDirectories: [],
      env: code.childEnv,
    };
    return await runAgent(config, HARNESS_ADAPTERS[code.harness].agent, DISCARDED_OUTPUT);
  } finally {
    memory.close();
  }
}

// The chosen profile and model when there is a choice. Otherwise, the profile of a new session
// without `--profile` for the project of `cwd`, with its smallest model. Throws when the profile
// does not resolve or does not accept the model.
export function resolveOneShotProfile(
  ctx: CommandContext,
  cwd: string,
  choice: LabeledChoice | undefined,
): OneShotProfile {
  const settings = assistantSettingsOf(ctx);
  if (choice !== undefined) {
    const selection = { explicit: choice.profile, explicitOrigin: choice.labels.profile };
    const code = resolveCodeConfig(settings, ctx, selection);
    const { model, labels } = choice;
    return {
      code,
      model: model === undefined ? smallestModel(code) : acceptedModel(code, model, labels.model),
    };
  }
  const { report, error } = reportDirectory(ctx, cwd);
  if (report === undefined) throw new Error(error ?? `no configuration report for ${cwd}`);
  const code = resolveCodeConfig(settings, ctx, { project: report.assistant });
  return { code, model: smallestModel(code) };
}

// The last accepted name is the smallest. Without a list, the profile's default model, or none.
function smallestModel(code: CodeConfig): string | undefined {
  return resolveModels(code).at(-1) ?? code.defaultModel;
}

function acceptedModel(code: CodeConfig, model: string, label: string): string {
  const models = resolveModels(code);
  if (models.includes(model)) return model;
  const profile = `profile ${JSON.stringify(code.profile)}`;
  throw new Error(
    models.length === 0
      ? `${label} is not accepted by ${profile}: ${NO_DECLARED_MODEL}, or omit ${label}.`
      : `${label} names ${JSON.stringify(model)}, which ${profile} does not accept; use one of: ${models.join(", ")}.`,
  );
}

async function resolveExecutableModel(
  ctx: CommandContext,
  memory: Memory,
  code: CodeConfig,
  model: string | undefined,
  cwd: string,
): Promise<string | undefined> {
  const selector = expandBuiltInAlias(code, expandModelAlias(model, code.modelAliases));
  const resolver =
    ctx.codeOverrides?.modelResolver ?? createExecutableModelResolver({}, { memory });
  return resolver(code.harness, selector, modelDiscoveryContext(code, cwd));
}
