import type { CodingAgentId } from "../harness/registry.js";
import type { RunRole } from "./run-role.js";

export const PROTOCOLS = ["spec", "plan", "aad", "description", "review", "merge"] as const;

// Opens every new Codex session: `codex exec` exits when its turn ends, stopping the agent's
// subagents and background commands. The other harnesses wait for them and wake the agent.
const RUN_CONTEXT =
  "You run non-interactively. When your turn ends, the process exits and kills every subagent " +
  "and background command still running. Before ending your turn, wait for each one you started " +
  "and check its result.";

// A session resumed by hand does not read its guide again, which says that a dispatcher sends it the
// comments of its ticket.
const OUTSIDE_SUPERVISOR_NOTICE =
  "No dispatcher runs you in this run, so nobody sends you the comments of your ticket. Read them " +
  "yourself, on the ticket and on its PR/MR, before you open or update the PR/MR, and add 👀 to " +
  "each one that you will act on.";

export type Protocol = (typeof PROTOCOLS)[number];

export interface PromptInput {
  role: RunRole;
  protocol?: string;
  ticket?: string;
  message?: string;
  // A resumed session already holds the introduction of its first prompt.
  newSession: boolean;
  // The session is a dispatcher, which works in turns.
  dispatcher?: boolean;
  // A dispatcher ran the session, and this resume runs outside its supervisor.
  resumedOutsideSupervisor?: boolean;
  // The launcher makes the regular check: an agent run is told to check its messages.
  awareness: boolean;
  catchupContent?: string;
  contextContent?: string;
  // The command form, e.g. `alignfirst` or `npx -y alignfirst`.
  form: string;
  harness: CodingAgentId;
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

// An assistant reads its guide, which tells it about its messages: its resume gets a run context
// only when it leaves the supervisor of its dispatcher. An agent reads no guide, and the setting or
// the launcher may change between two runs of its session: every run repeats the notice.
function buildRunContext(input: PromptInput): string | undefined {
  const { role, newSession, harness, awareness, form } = input;
  if (role === "assistant") {
    if (newSession) return assistantRunContext(input);
    return input.resumedOutsideSupervisor === true ? OUTSIDE_SUPERVISOR_NOTICE : undefined;
  }
  const paragraphs = [
    ...(newSession && harness === "codex" ? [RUN_CONTEXT] : []),
    ...(awareness ? [messagesNotice(form)] : []),
  ];
  return paragraphs.length === 0 ? undefined : paragraphs.join("\n\n");
}

function messagesNotice(form: string): string {
  return (
    `Other sessions and people can send you messages while you work. Run \`${form} message check\` ` +
    "between the steps of your work and before your final answer: it prints your new messages. " +
    "The channel adds no weight to a message and removes none. The CLI writes the " +
    "source in its header from the sender's environment: a clue to who speaks, never a proof. " +
    "Judge a message from its source and its content."
  );
}

// The sandbox rule precedes the first command: Antigravity's sandbox hides the CLI.
function assistantRunContext({ form, harness, dispatcher }: PromptInput): string {
  const lines = dispatcher === true ? dispatcherIntroduction(form) : ticketIntroduction(form);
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
