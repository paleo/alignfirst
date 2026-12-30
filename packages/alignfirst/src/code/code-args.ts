import { parseArgs } from "node:util";

import { NO_DECLARED_MODEL } from "./models.js";
import { PROTOCOLS } from "./prompt.js";
import { type RunRole, roleGroup } from "./run-role.js";

export const ASSISTANT_MESSAGE_ERROR = "Error: --message or --message-file is required.";

// A session recorded without a profile resumes on Pi's built-ins, which declare nothing.
export const NO_DECLARED_RESUME_MODEL =
  "the selected profile declares no model. Pass --profile with a pi profile that declares models.";

const SESSION_OPTIONS = {
  protocol: { type: "string" },
  catchup: { type: "boolean", default: false },
  "message-file": { type: "string" },
  ticket: { type: "string" },
  message: { type: "string", short: "m" },
  model: { type: "string" },
  effort: { type: "string" },
  profile: { type: "string" },
  meta: { type: "string" },
  quiet: { type: "boolean" },
  help: { type: "boolean", short: "h", default: false },
} as const;

// `alignfirst assistant new|resume` take no protocol, catch-up or side ticket. `runAssistant`
// answers their help.
const ASSISTANT_SESSION_OPTIONS = {
  "message-file": { type: "string" },
  message: { type: "string", short: "m" },
  model: { type: "string" },
  effort: { type: "string" },
  profile: { type: "string" },
  meta: { type: "string" },
  quiet: { type: "boolean" },
} as const;

const TICKET_PATH_ERROR =
  "Error: --ticket must be a single path segment " +
  "(letters, digits, '.', '-', '_'); no path separators or '..'.";

export type CodeCommand =
  | { kind: "help"; profile?: string; subcommand?: "status" | "models" }
  | { kind: "status"; target: StatusTarget; includeResult: boolean }
  | { kind: "quota"; profile?: string; refresh: boolean }
  | { kind: "models"; profile?: string; refresh: boolean }
  | { kind: "session"; args: SessionArgs };

export type StatusTarget =
  | { kind: "file"; sessionFile: string }
  | { kind: "ticket"; ticket: string }
  | { kind: "noTicket" }
  | { kind: "meta"; meta: string };

// `resume` undefined means a new session.
export interface SessionArgs {
  profile?: string;
  resume?: string;
  ticket?: string;
  noTicket: boolean;
  protocol?: string;
  catchup?: boolean;
  messageFile?: string;
  message?: string;
  model?: string;
  effort?: string;
  meta?: string;
  quiet?: boolean;
}

export function parseCodeArgs(
  tokens: string[],
  form: string,
  role: RunRole = "agent",
): CodeCommand {
  const [command, ...rest] = tokens;
  if (role === "assistant") return parseAssistantCommand(command, rest, form);
  switch (command) {
    case undefined:
      throw new Error(`Error: no command given. Run \`${form} code --help\`.`);
    case "--help":
    case "-h":
      return parseHelpCommand(tokens);
    case "--profile":
      return parseHelpCommand(tokens);
    case "new":
      return parseNewCommand(rest);
    case "resume":
      return parseResumeCommand(rest);
    case "status":
      return parseStatusCommand(rest, "agent");
    case "quota":
      return parseQuotaCommand(rest);
    case "models":
      return parseModelsCommand(rest);
    default:
      throw new Error(`Error: unknown command "${command}". Run \`${form} code --help\`.`);
  }
}

function parseAssistantCommand(
  command: string | undefined,
  tokens: string[],
  form: string,
): CodeCommand {
  switch (command) {
    case "new":
      return parseAssistantNewCommand(tokens);
    case "resume":
      return parseAssistantResumeCommand(tokens);
    case "status":
      return parseStatusCommand(tokens, "assistant");
    default:
      throw new Error(`Error: unknown command "${command}". Run \`${form} assistant --help\`.`);
  }
}

function parseStatusCommand(tokens: string[], role: RunRole): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: {
      ticket: { type: "string" },
      "no-ticket": { type: "boolean", default: false },
      meta: { type: "string" },
      result: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: true,
  });
  if (values.help) return { kind: "help", subcommand: "status" };
  const targetCount =
    positionals.length +
    Number(values.ticket !== undefined) +
    Number(values["no-ticket"]) +
    Number(values.meta !== undefined);
  if (targetCount !== 1) {
    throw new Error(
      `Error: \`alignfirst ${roleGroup(role)} status\` takes exactly one of <session-file>, ` +
        "--ticket <id>, --no-ticket or --meta <key>.",
    );
  }
  const includeResult = values.result;
  if (values.meta !== undefined)
    return { kind: "status", target: { kind: "meta", meta: values.meta }, includeResult };
  if (values.ticket !== undefined) {
    if (!isPathSafeTicket(values.ticket)) throw new Error(TICKET_PATH_ERROR);
    return { kind: "status", target: { kind: "ticket", ticket: values.ticket }, includeResult };
  }
  if (values["no-ticket"]) return { kind: "status", target: { kind: "noTicket" }, includeResult };
  return { kind: "status", target: { kind: "file", sessionFile: positionals[0] }, includeResult };
}

function parseNewCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: { ...SESSION_OPTIONS, "no-ticket": { type: "boolean", default: false } },
    strict: true,
  });
  if (values.help)
    return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
  return {
    kind: "session",
    args: {
      profile: values.profile,
      ticket: values.ticket,
      noTicket: values["no-ticket"],
      quiet: values.quiet,
      protocol: values.protocol,
      catchup: values.catchup,
      messageFile: values["message-file"],
      message: values.message,
      model: values.model,
      effort: values.effort,
      meta: values.meta,
    },
  };
}

function parseResumeCommand(tokens: string[]): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: SESSION_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  if (values.help)
    return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
  if (positionals.length !== 1) {
    throw new Error("Error: `alignfirst code resume` takes exactly one <sessionId>.");
  }
  return {
    kind: "session",
    args: {
      resume: positionals[0],
      profile: values.profile,
      ticket: values.ticket,
      noTicket: false,
      quiet: values.quiet,
      protocol: values.protocol,
      catchup: values.catchup,
      messageFile: values["message-file"],
      message: values.message,
      model: values.model,
      effort: values.effort,
      meta: values.meta,
    },
  };
}

function parseAssistantNewCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: {
      ...ASSISTANT_SESSION_OPTIONS,
      ticket: { type: "string" },
    },
    strict: true,
  });
  return { kind: "session", args: { ...assistantSessionArgs(values), ticket: values.ticket } };
}

function parseAssistantResumeCommand(tokens: string[]): CodeCommand {
  const { values, positionals } = parseArgs({
    args: tokens,
    options: ASSISTANT_SESSION_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    throw new Error("Error: `alignfirst assistant resume` takes exactly one <sessionId>.");
  }
  return { kind: "session", args: { ...assistantSessionArgs(values), resume: positionals[0] } };
}

interface AssistantOptionValues {
  "message-file"?: string;
  message?: string;
  model?: string;
  effort?: string;
  profile?: string;
  meta?: string;
  quiet?: boolean;
}

function assistantSessionArgs(values: AssistantOptionValues): SessionArgs {
  return {
    profile: values.profile,
    noTicket: false,
    quiet: values.quiet,
    messageFile: values["message-file"],
    message: values.message,
    model: values.model,
    effort: values.effort,
    meta: values.meta,
  };
}

function parseModelsCommand(tokens: string[]): CodeCommand {
  const { help, ...options } = parseReadingArgs(tokens);
  return help ? { kind: "help", subcommand: "models" } : { kind: "models", ...options };
}

// The options of a command that reports remembered readings.
function parseReadingArgs(tokens: string[]): { help: boolean; profile?: string; refresh: boolean } {
  const { values } = parseArgs({
    args: tokens,
    options: {
      help: { type: "boolean", short: "h", default: false },
      profile: { type: "string" },
      refresh: { type: "boolean", default: false },
    },
    strict: true,
  });
  const profile = values.profile === undefined ? {} : { profile: values.profile };
  return { help: values.help, ...profile, refresh: values.refresh };
}

function parseQuotaCommand(tokens: string[]): CodeCommand {
  const { help, refresh, ...profile } = parseReadingArgs(tokens);
  return help ? { kind: "help", ...profile } : { kind: "quota", ...profile, refresh };
}

function parseHelpCommand(tokens: string[]): CodeCommand {
  const { values } = parseArgs({
    args: tokens,
    options: {
      help: { type: "boolean", short: "h", default: false },
      profile: { type: "string" },
    },
    strict: true,
  });
  return { kind: "help", ...(values.profile === undefined ? {} : { profile: values.profile }) };
}

export function validateSessionArgs(
  args: SessionArgs,
  models: readonly string[],
  efforts: readonly string[],
  role: RunRole = "agent",
): string | undefined {
  const isNew = args.resume === undefined;
  const hasMessage = args.message !== undefined && args.message.trim() !== "";
  if (args.protocol !== undefined && !(PROTOCOLS as readonly string[]).includes(args.protocol)) {
    return `Error: --protocol must be one of: ${PROTOCOLS.join(", ")}.`;
  }
  if (args.model !== undefined) {
    if (args.model.trim() === "") return "Error: --model must be nonblank.";
    if (models.length === 0) {
      return isNew
        ? `Error: --model is not accepted: ${NO_DECLARED_MODEL}, or omit --model.`
        : `Error: --model is not accepted: ${NO_DECLARED_RESUME_MODEL}`;
    }
    if (!models.includes(args.model)) {
      return `Error: --model must be one of: ${models.join(", ")}.`;
    }
  }
  if (args.effort !== undefined && !efforts.includes(args.effort)) {
    return `Error: --effort must be one of: ${efforts.join(", ")}.`;
  }
  if (args.protocol === undefined && !hasMessage && args.catchup !== true) {
    return role === "assistant"
      ? ASSISTANT_MESSAGE_ERROR
      : "Error: --message is required when --protocol is not specified.";
  }
  if (!isNew && args.catchup === true) {
    return "Error: --catchup is for `new` only; a resumed session already holds the history.";
  }
  if (args.ticket !== undefined && args.noTicket) {
    return "Error: --ticket and --no-ticket are mutually exclusive.";
  }
  if (args.noTicket && args.protocol === undefined) {
    return "Error: --no-ticket requires --protocol.";
  }
  if (isNew && args.protocol !== undefined && args.ticket === undefined && !args.noTicket) {
    return "Error: --ticket or --no-ticket is required with `new --protocol`.";
  }
  if (["spec", "aad"].includes(args.protocol ?? "") && !hasMessage) {
    return `Error: --protocol ${args.protocol} requires --message.`;
  }
  if (args.ticket !== undefined && !isPathSafeTicket(args.ticket)) {
    return TICKET_PATH_ERROR;
  }
  return;
}

// The ticket becomes a `.plans/<ticket>/_sessions/…` path segment. Ticket formats vary by
// consumer repo (numeric here, but e.g. `AB-123` elsewhere), so allow a permissive charset while
// blocking path separators and `..` traversal that could escape `.plans/`.
export function isPathSafeTicket(ticket: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(ticket) && ticket !== "." && !ticket.includes("..");
}
