import { reportDirectory } from "../commands/config.js";
import type { CommandContext, Output } from "../context.js";
import { createMemory, type Memory } from "../memory/memory.js";
import { assistantSettingsOf } from "../settings.js";
import { type CodeConfig, resolveCodeConfig } from "./code-config.js";
import { createAgentAdapter } from "./coding-agent.js";
import { renderAuthenticationFailure } from "./login.js";
import {
  createExecutableModelResolver,
  expandBuiltInAlias,
  expandModelAlias,
  resolveModels,
} from "./models.js";
import { modelDiscoveryContext, nativeContext } from "./native-context.js";
import { type RunConfig, runAgent } from "./run-agent.js";

const DISCARDED_OUTPUT: Output = { write: () => {} };

export interface OneShotRequest {
  // The directory the agent runs from, and whose project selects the profile.
  cwd: string;
  prompt: string;
}

// Runs one prompt with the smallest model of the effective agent profile, without a session file
// or an activity record. Returns the agent's final response. Throws when the run fails.
export async function runOneShot(ctx: CommandContext, request: OneShotRequest): Promise<string> {
  const memory = createMemory(ctx.home);
  try {
    const code = resolveOneShotProfile(ctx, request.cwd);
    const config: RunConfig = {
      role: "agent",
      prompt: request.prompt,
      nativeContext: nativeContext(code),
      authenticationFailure: renderAuthenticationFailure(code, request.cwd),
      cwd: request.cwd,
      quiet: true,
      executableModel: await resolveSmallestModel(ctx, memory, code, request.cwd),
      effort: code.defaultEffort,
      skipPermissions: code.skipPermissions,
      additionalDirectories: [],
      env: code.childEnv,
    };
    const result = await runAgent(config, createAgentAdapter(code.harness), DISCARDED_OUTPUT);
    if (result.status === "failed") throw new Error(result.result);
    return result.result;
  } finally {
    memory.close();
  }
}

// The profile of a new session without `--profile`, for the project of `cwd`. Throws when none
// resolves.
export function resolveOneShotProfile(ctx: CommandContext, cwd: string): CodeConfig {
  const { report, error } = reportDirectory(ctx, cwd);
  if (report === undefined) throw new Error(error ?? `no configuration report for ${cwd}`);
  return resolveCodeConfig(assistantSettingsOf(ctx), ctx.env, { project: report.assistant });
}

// The last accepted name is the smallest. Without a list, the profile's default model, or none.
async function resolveSmallestModel(
  ctx: CommandContext,
  memory: Memory,
  code: CodeConfig,
  cwd: string,
): Promise<string | undefined> {
  const model = resolveModels(code).at(-1) ?? code.defaultModel;
  const selector = expandBuiltInAlias(code, expandModelAlias(model, code.modelAliases));
  const resolver =
    ctx.codeOverrides?.modelResolver ?? createExecutableModelResolver({}, { memory });
  return resolver(code.harness, selector, modelDiscoveryContext(code, cwd));
}
