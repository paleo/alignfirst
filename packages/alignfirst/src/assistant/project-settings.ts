import type { ProjectConfig } from "../project-config-types.js";

// The settings of `alignfirst.json`'s `assistant` section, with their defaults.
export interface AssistantProjectSettings {
  questionChannel?: string;
  maxParallelTickets: number;
  autoMerge: boolean;
}

export function resolveAssistantProjectSettings(
  config: ProjectConfig | undefined,
): AssistantProjectSettings {
  const assistant = config?.assistant;
  return {
    questionChannel: assistant?.questionChannel,
    maxParallelTickets: assistant?.orchestration?.maxParallelTickets ?? 2,
    autoMerge: assistant?.orchestration?.autoMerge ?? false,
  };
}
