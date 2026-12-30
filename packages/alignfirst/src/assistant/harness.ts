import type { Platform } from "../harness/harness.js";
import { openclaw } from "../harness/openclaw/openclaw.js";
import {
  type CodingAgentId,
  detectCodingAgents,
  HARNESS_IDS,
  type HarnessId,
  harness,
  hasMarker,
  isHarnessId,
} from "../harness/registry.js";
import {
  ASSISTANT_HARNESS_VARIABLE,
  LEGACY_ASSISTANT_HARNESS_VARIABLE,
} from "./harness-variables.js";

// `detected` explains an unrecognized harness in diagnostics.
export interface AssistantHarness {
  harness: HarnessId | undefined;
  detected: CodingAgentId[];
}

// An agent launched by `alignfirst code` from OpenClaw inherits OPENCLAW_SHELL: detection wins.
export function resolveAssistantHarness(env: NodeJS.ProcessEnv): AssistantHarness {
  const request = requestedHarness(env);
  const detected = detectCodingAgents(env);
  if (request !== undefined) {
    if (!isHarnessId(request.value)) {
      throw new Error(
        `Error: invalid ${request.variable}: use ${HARNESS_IDS.join(", ")}, or leave it unset.`,
      );
    }
    return { harness: request.value, detected };
  }
  if (detected.length === 1) return { harness: detected[0], detected };
  if (detected.length === 0 && hasMarker(openclaw, env)) {
    return { harness: openclaw.id, detected };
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

/** A terminal, a cron or a CI job: no harness is requested and none is detected. */
export function isOutsideHarness(env: NodeJS.ProcessEnv): boolean {
  const { harness, detected } = resolveAssistantHarness(env);
  return harness === undefined && detected.length === 0;
}

/** The guide's block selector. An unrecognized harness is taken for a coding agent. */
export function platformOf(id: HarnessId | undefined): Platform {
  return id === undefined ? "codingAgent" : harness(id).platform;
}
