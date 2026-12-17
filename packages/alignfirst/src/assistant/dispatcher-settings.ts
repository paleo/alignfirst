import type { DispatcherConfig, ProjectConfig } from "../project-config-types.js";

// The settings of `alignfirst.json`'s `dispatcher` section, with the default of `autoMerge`.
export interface DispatcherSettings extends DispatcherConfig {
  autoMerge: boolean;
}

/** The settings of a dispatcher started in the project, or `undefined` without the section. */
export function resolveDispatcherSettings(
  config: ProjectConfig | undefined,
): DispatcherSettings | undefined {
  const dispatcher = config?.dispatcher;
  if (dispatcher === undefined) return;
  return { ...dispatcher, autoMerge: dispatcher.autoMerge ?? false };
}
