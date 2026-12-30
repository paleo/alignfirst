// The environment variables that name the harness of an assistant, and those that give a session its
// role and its caller identity.

export const ASSISTANT_HARNESS_VARIABLE = "ALIGNFIRST_ASSISTANT_HARNESS";
// compat(aligndev): remove in v1
export const LEGACY_ASSISTANT_HARNESS_VARIABLE = "ALIGNDEV_ASSISTANT_HARNESS";
// Set to `1` in the environment of a coding agent that `alignfirst code` launches.
export const DELEGATED_AGENT_VARIABLE = "ALIGNFIRST_DELEGATED_AGENT";
// Set in the environment of a coding agent that `alignfirst code` launches: its caller identity.
export const AGENT_ID_VARIABLE = "ALIGNFIRST_AGENT_ID";
// Set in the environment of an assistant that `assistant new` started: its caller identity.
export const ASSISTANT_ID_VARIABLE = "ALIGNFIRST_ASSISTANT_ID";
// Set to `1` in the environment of a turn of `dispatcher run`.
export const DISPATCHER_VARIABLE = "ALIGNFIRST_DISPATCHER";
// Set to `1` in the environment of an assistant that the supervisor of a dispatcher runs on a ticket.
export const DISPATCHED_VARIABLE = "ALIGNFIRST_DISPATCHED";
// The variables that give a child its role. The required layer of the child environment alone
// sets them.
export const ROLE_VARIABLES = [
  DELEGATED_AGENT_VARIABLE,
  AGENT_ID_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  DISPATCHER_VARIABLE,
  DISPATCHED_VARIABLE,
] as const;
