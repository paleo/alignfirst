import type { CodingAgent } from "./coding-agent.js";
import { WAKE_TURNS } from "./pi-agent.js";

export const PROTOCOLS = ["spec", "plan", "aad", "description", "review", "merge"] as const;

// Opens every new session. Codex kills its subagents when its turn ends; Claude waits for them.
const RUN_CONTEXT =
  "You run non-interactively. When your turn ends, the process exits and kills every subagent " +
  "and background command still running. Before ending your turn, wait for each one you started " +
  "and check its result.";

// The Pi adapter keeps Pi alive while `@alignfirst/pi-jobs` reports running jobs.
const PI_RUN_CONTEXT =
  "You run non-interactively. Jobs started with the `background` tool, or with the `subagent` " +
  "tool and `background: true`, keep running after your turn ends. When they end, a wake turn " +
  `delivers their notices. The run grants at most ${WAKE_TURNS} wake turns; the last one is ` +
  "your final turn, and jobs still running when the run ends are stopped. Without these tools, " +
  "the run ends with your first turn and kills every subagent and background command still " +
  "running: before ending your turn, wait for each one you started and check its result.";

export type Protocol = (typeof PROTOCOLS)[number];

export interface PromptInput {
  protocol?: string;
  ticket?: string;
  message?: string;
  // A resumed session already holds the run context from its first prompt.
  newSession: boolean;
  catchupContent?: string;
  contextContent?: string;
  // The command form, e.g. `alignfirst` or `npx -y alignfirst`.
  form: string;
  harness: CodingAgent;
}

export function buildPrompt(input: PromptInput): string {
  const { protocol, ticket, message, newSession, catchupContent, contextContent, form, harness } =
    input;
  const instruction =
    protocol === undefined ? message : buildProtocolPrompt(form, protocol, ticket, message);
  const sections: string[] = [];
  if (newSession) sections.push("## Run context", runContext(harness));
  if (contextContent !== undefined) sections.push("## Project context", contextContent.trimEnd());
  if (catchupContent !== undefined) sections.push("## Ticket history", catchupContent);
  if (sections.length === 0) return instruction ?? "";
  sections.push("## Current instruction", currentInstruction(instruction, catchupContent));
  return sections.join("\n\n");
}

function runContext(harness: CodingAgent): string {
  return harness === "pi" ? PI_RUN_CONTEXT : RUN_CONTEXT;
}

function currentInstruction(
  instruction: string | undefined,
  catchupContent: string | undefined,
): string {
  const blank = instruction === undefined || instruction.trim() === "";
  if (blank && catchupContent !== undefined) {
    return "Summarize the ticket history briefly, including what remains unfinished.";
  }
  return instruction ?? "";
}

function buildProtocolPrompt(
  form: string,
  protocol: string,
  ticket?: string,
  message?: string,
): string {
  const ticketPart = ticket === undefined ? "" : ` Ticket ID = ${ticket}.`;
  const messagePart = message === undefined ? "" : `\n\n${message}`;
  return `Run \`${form} guide ${protocol}\` and follow the protocol.${ticketPart}${messagePart}`;
}
