import type { AssistantConfig, ProjectConfig } from "../project-config-types.js";

/** The settings of an assistant that works in the project, with the default of `newTicket`. */
export function resolveAssistantSettings(
  config: ProjectConfig | undefined,
): Required<AssistantConfig> {
  return { newTicket: config?.assistant?.newTicket ?? "ask" };
}
