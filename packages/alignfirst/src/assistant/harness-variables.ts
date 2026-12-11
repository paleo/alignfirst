// Apart from `harness.ts`, so that `code/run-agent.ts` imports them without an import cycle.
export const ASSISTANT_HARNESS_VARIABLE = "ALIGNFIRST_ASSISTANT_HARNESS";
// compat(aligndev): remove in v1
export const LEGACY_ASSISTANT_HARNESS_VARIABLE = "ALIGNDEV_ASSISTANT_HARNESS";
// Set in the environment of a sub-assistant: its caller identity.
export const ASSISTANT_ID_VARIABLE = "ALIGNFIRST_ASSISTANT_ID";
