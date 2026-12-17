import type { ProjectConfig, SpecGateConfig } from "../project-config-types.js";

// The settings of `alignfirst.json`'s `dispatcher` section, with their defaults.
export interface DispatcherSettings {
  questionChannel?: string;
  ticketProject?: string;
  specGate: SpecGateConfig;
  maxParallelTickets: number;
  autoMerge: boolean;
}

/** The settings of a dispatcher started in the project, or `undefined` without the section. */
export function resolveDispatcherSettings(
  config: ProjectConfig | undefined,
): DispatcherSettings | undefined {
  const dispatcher = config?.dispatcher;
  if (dispatcher === undefined) return;
  return {
    questionChannel: dispatcher.questionChannel,
    ticketProject: dispatcher.ticketProject,
    specGate: dispatcher.specGate,
    maxParallelTickets: dispatcher.maxParallelTickets ?? 2,
    autoMerge: dispatcher.autoMerge ?? false,
  };
}

/** What a project needs to start a dispatcher, for the settings section and the refusal. */
export function dispatcherSectionHint(form: string): string {
  return (
    "A dispatcher needs a `dispatcher` section in the `alignfirst.json` of the project where it " +
    "starts, with `specGate.request` and `specGate.ready`. " +
    `Run \`${form} setup guide assistant-project\`.`
  );
}
