import { type CodingAgent, detectCodingAgents } from "../code/coding-agent.js";
import {
  ASSISTANT_HARNESS_VARIABLE,
  LEGACY_ASSISTANT_HARNESS_VARIABLE,
} from "./harness-variables.js";

export const HARNESSES = ["claude", "codex", "pi", "agy", "grok", "openclaw"] as const;

// The software that runs a session: the assistant's, or the coding agent's.
export type Harness = (typeof HARNESSES)[number];

// The guide's block selector, derived from the assistant's harness.
export type Platform = "openclaw" | "codingAgent";

// `detected` explains an unrecognized harness in diagnostics.
export interface AssistantHarness {
  harness: Harness | undefined;
  detected: CodingAgent[];
}

// An agent launched by `alignfirst code` from OpenClaw inherits OPENCLAW_SHELL: detection wins.
export function resolveAssistantHarness(env: NodeJS.ProcessEnv): AssistantHarness {
  const request = requestedHarness(env);
  const detected = detectCodingAgents(env);
  if (request !== undefined) {
    if (!isHarness(request.value)) {
      throw new Error(
        `Error: invalid ${request.variable}: use ${HARNESSES.join(", ")}, or leave it unset.`,
      );
    }
    return { harness: request.value, detected };
  }
  if (detected.length === 1) return { harness: detected[0], detected };
  if (detected.length === 0 && env.OPENCLAW_SHELL === "exec") {
    return { harness: "openclaw", detected };
  }
  return { harness: undefined, detected };
}

interface HarnessRequest {
  variable: string;
  value: string;
}

function requestedHarness(env: NodeJS.ProcessEnv): HarnessRequest | undefined {
  // compat(aligndev): remove in v1
  for (const variable of [ASSISTANT_HARNESS_VARIABLE, LEGACY_ASSISTANT_HARNESS_VARIABLE]) {
    const value = env[variable];
    if (value !== undefined && value !== "") return { variable, value };
  }
  return;
}

function isHarness(value: string): value is Harness {
  return (HARNESSES as readonly string[]).includes(value);
}

/** A terminal, a cron or a CI job: no harness is requested and none is detected. */
export function isOutsideHarness(env: NodeJS.ProcessEnv): boolean {
  const { harness, detected } = resolveAssistantHarness(env);
  return harness === undefined && detected.length === 0;
}

export function platformOf(harness: Harness | undefined): Platform {
  return harness === "openclaw" ? "openclaw" : "codingAgent";
}
