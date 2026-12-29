import {
  AGENT_ID_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  DISPATCHER_VARIABLE,
} from "./assistant/harness-variables.js";
import { detectCodingAgents } from "./code/coding-agent.js";
import { HARNESS_ENVIRONMENTS } from "./code/harness-environment.js";

// The session that calls the CLI. Watches and the assistant tree belong to it.
export interface CallerIdentity {
  // `assistant:<id>`, `agent:<id>`, or `<harness>:<session id>`.
  key: string;
  kind: "assistant" | "agent" | "session";
}

// A non-interactive assistant first, then a coding agent of `alignfirst code`, then the session of
// the single detected harness. A plain terminal, an OpenClaw session or several detected harnesses
// have no identity.
export function resolveCallerIdentity(env: NodeJS.ProcessEnv): CallerIdentity | undefined {
  const assistantId = nonEmpty(env[ASSISTANT_ID_VARIABLE]);
  if (assistantId !== undefined)
    return { key: assistantIdentityKey(assistantId), kind: "assistant" };
  const agentId = nonEmpty(env[AGENT_ID_VARIABLE]);
  if (agentId !== undefined) return { key: agentIdentityKey(agentId), kind: "agent" };
  const detected = detectCodingAgents(env);
  if (detected.length !== 1) return;
  const [harness] = detected;
  const sessionId = nonEmpty(env[HARNESS_ENVIRONMENTS[harness].sessionIdVariable]);
  if (sessionId === undefined) return;
  return { key: `${harness}:${sessionId}`, kind: "session" };
}

/** `assistant:<id>`, the caller identity key of an assistant. */
export function assistantIdentityKey(assistantId: string): string {
  return `assistant:${assistantId}`;
}

export function isAssistantIdentityKey(key: string): boolean {
  return key.startsWith(assistantIdentityKey(""));
}

/** `agent:<id>`, the caller identity key of a coding agent that `alignfirst code` launched. */
export function agentIdentityKey(agentId: string): string {
  return `agent:${agentId}`;
}

/** The ID of the dispatcher whose session calls the CLI. */
export function dispatcherSessionId(env: NodeJS.ProcessEnv): string | undefined {
  return env[DISPATCHER_VARIABLE] === "1" ? nonEmpty(env[ASSISTANT_ID_VARIABLE]) : undefined;
}

/** A non-interactive assistant other than a dispatcher: it works on a ticket. */
export function isTicketAssistant(env: NodeJS.ProcessEnv): boolean {
  return nonEmpty(env[ASSISTANT_ID_VARIABLE]) !== undefined && env[DISPATCHER_VARIABLE] !== "1";
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}
