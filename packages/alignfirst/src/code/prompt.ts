import type { CodingAgent } from "./coding-agent.js";
import type { RunRole } from "./run-role.js";

export const PROTOCOLS = ["spec", "plan", "aad", "description", "review", "merge"] as const;

// Opens every new Codex session: `codex exec` exits when its turn ends, stopping the agent's
// subagents and background commands. The other harnesses wait for them and wake the agent.
const RUN_CONTEXT =
  "You run non-interactively. When your turn ends, the process exits and kills every subagent " +
  "and background command still running. Before ending your turn, wait for each one you started " +
  "and check its result.";

export type Protocol = (typeof PROTOCOLS)[number];

export interface PromptInput {
  role: RunRole;
  protocol?: string;
  ticket?: string;
  message?: string;
  // A resumed session already holds the run context from its first prompt.
  newSession: boolean;
  // The session is a dispatcher, which works in turns.
  dispatcher?: boolean;
  catchupContent?: string;
  contextContent?: string;
  // The command form, e.g. `alignfirst` or `npx -y alignfirst`.
  form: string;
  harness: CodingAgent;
}

export function buildPrompt(input: PromptInput): string {
  const { protocol, ticket, message, catchupContent, contextContent, form } = input;
  const instruction =
    protocol === undefined ? message : buildProtocolPrompt(form, protocol, ticket, message);
  const sections: string[] = [];
  const runContext = buildRunContext(input);
  if (runContext !== undefined) sections.push("## Run context", runContext);
  if (contextContent !== undefined) sections.push("## Project context", contextContent.trimEnd());
  if (catchupContent !== undefined) sections.push("## Ticket history", catchupContent);
  if (sections.length === 0) return instruction ?? "";
  sections.push("## Current instruction", currentInstruction(instruction, catchupContent));
  return sections.join("\n\n");
}

function buildRunContext(input: PromptInput): string | undefined {
  const { role, newSession, harness } = input;
  if (!newSession) return;
  if (role === "assistant") return assistantRunContext(input);
  if (harness === "codex") return RUN_CONTEXT;
  return;
}

// The sandbox rule precedes the first command: Antigravity's sandbox hides the CLI.
function assistantRunContext({ form, harness, dispatcher }: PromptInput): string {
  const lines = [
    ...(dispatcher === true ? dispatcherIntroduction(form) : ticketIntroduction(form)),
    "I trust you with this task, and I am counting on you. Take it to heart and give it your " +
      "best. Step back and look at the big picture. Be as autonomous as you can: ask only what " +
      "truly requires the user's attention.",
  ];
  if (harness === "agy")
    lines.push(
      `Run every \`${form}\` command with \`BypassSandbox: true\`: the sandbox hides the CLI.`,
    );
  lines.push(`Run \`${form} assistant guide\` and follow it.`);
  return lines.join("\n");
}

function dispatcherIntroduction(form: string): string[] {
  return [
    `You are an AlignFirst Assistant, started as a dispatcher by \`${form} dispatcher run\`.`,
    "You work in turns, and nobody reads the conversation while you work. Each message brings " +
      "new events: handle them, then end your turn. The next events open your next turn.",
  ];
}

function ticketIntroduction(form: string): string[] {
  return [
    `You are an AlignFirst Assistant, started by \`${form} assistant new\`.`,
    "You run non-interactively: nobody reads the conversation while you work, and your final " +
      "message is your report to whoever started you.",
  ];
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
