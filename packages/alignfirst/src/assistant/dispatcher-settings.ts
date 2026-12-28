import type { DispatcherConfig, ProjectConfig, ReviewConfig } from "../project-config-types.js";
import { isOutsideHarness } from "./harness.js";
import { ASSISTANT_ID_VARIABLE, DISPATCHER_VARIABLE } from "./harness-variables.js";

const DEFAULT_MAX_CONTEXT_TOKENS = 200_000;

// The settings of `alignfirst.json`'s `dispatcher` section, with their defaults.
export interface DispatcherSettings extends DispatcherConfig {
  review: ReviewSettings;
  ownAccount: boolean;
  maxContextTokens: number;
}

/** The review policy, with the default of `when`. */
export interface ReviewSettings extends ReviewConfig {
  when: "always" | string[];
}

/** The settings of a dispatcher started in the project, or `undefined` without the section. */
export function resolveDispatcherSettings(
  config: ProjectConfig | undefined,
): DispatcherSettings | undefined {
  const dispatcher = config?.dispatcher;
  if (dispatcher === undefined) return;
  return {
    ...dispatcher,
    review: { ...dispatcher.review, when: dispatcher.review?.when ?? "always" },
    ownAccount: dispatcher.ownAccount ?? false,
    maxContextTokens: dispatcher.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS,
  };
}

/** A dispatcher session, or a caller outside any harness: the readers of the dispatcher settings. */
export function readsDispatcherSettings(env: NodeJS.ProcessEnv): boolean {
  const assistantId = env[ASSISTANT_ID_VARIABLE];
  if (assistantId !== undefined && assistantId !== "") return env[DISPATCHER_VARIABLE] === "1";
  return isOutsideHarness(env);
}
