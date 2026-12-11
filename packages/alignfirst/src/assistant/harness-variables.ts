// Apart from `harness.ts`, so that `code/run-agent.ts` imports them without an import cycle.
export const ASSISTANT_HARNESS_VARIABLE = "ALIGNFIRST_ASSISTANT_HARNESS";
// compat(aligndev): remove in v1
export const LEGACY_ASSISTANT_HARNESS_VARIABLE = "ALIGNDEV_ASSISTANT_HARNESS";
// Set to `1` in the environment of a coding agent that `alignfirst code` launches.
export const DELEGATED_AGENT_VARIABLE = "ALIGNFIRST_DELEGATED_AGENT";
// Set in the environment of a sub-assistant: its caller identity.
export const ASSISTANT_ID_VARIABLE = "ALIGNFIRST_ASSISTANT_ID";
// Set to `1` in the environment of a sub-assistant that may start sub-assistants.
export const ALLOW_SUB_ASSISTANTS_VARIABLE = "ALIGNFIRST_ALLOW_SUB_ASSISTANTS";
// The variables that give a child its role. The required layer of the child environment alone
// sets them.
export const ROLE_VARIABLES = [
  DELEGATED_AGENT_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  ALLOW_SUB_ASSISTANTS_VARIABLE,
] as const;
