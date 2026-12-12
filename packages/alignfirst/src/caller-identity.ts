import { ASSISTANT_ID_VARIABLE } from "./assistant/harness-variables.js";
import { detectCodingAgents } from "./code/coding-agent.js";
import { HARNESS_ENVIRONMENTS } from "./code/harness-environment.js";

// The session that calls the CLI. Watches and the assistant tree belong to it.
export interface CallerIdentity {
  // `assistant:<id>`, or `<harness>:<session id>`.
  key: string;
  kind: "assistant" | "session";
}

// A non-interactive assistant first, then the session of the single detected harness. A plain
// terminal, an OpenClaw session or several detected harnesses have no identity.
export function resolveCallerIdentity(env: NodeJS.ProcessEnv): CallerIdentity | undefined {
  const assistantId = nonEmpty(env[ASSISTANT_ID_VARIABLE]);
  if (assistantId !== undefined) return { key: `assistant:${assistantId}`, kind: "assistant" };
  const detected = detectCodingAgents(env);
  if (detected.length !== 1) return;
  const [harness] = detected;
  const sessionId = nonEmpty(env[HARNESS_ENVIRONMENTS[harness].sessionIdVariable]);
  if (sessionId === undefined) return;
  return { key: `${harness}:${sessionId}`, kind: "session" };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}
