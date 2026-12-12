// What a run of the `code` engine starts: a coding agent, or an AlignFirst Assistant.
export type RunRole = "agent" | "assistant";

// The command group that launches and reads the runs of a role.
export function roleGroup(role: RunRole): "code" | "assistant" {
  return role === "agent" ? "code" : "assistant";
}
