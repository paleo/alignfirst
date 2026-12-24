import { resolveAssistantSettings } from "../assistant/assistant-settings.js";
import {
  type DispatcherSettings,
  readsDispatcherSettings,
  resolveDispatcherSettings,
} from "../assistant/dispatcher-settings.js";
import type { CommandContext } from "../context.js";
import { renderConventionsSection } from "../conventions.js";
import { readInstructions } from "../instructions.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { resolveProjectConfig } from "../project-config.js";
import type { AssistantConfig, DispatcherConfig, TrackerConfig } from "../project-config-types.js";
import {
  assertInstructionsInRoot,
  type ItemLocation,
  layoutOf,
  type ProjectLayout,
} from "../project-layout.js";
import { renderWorkspaceGuidance } from "../workspace-guidance.js";

const NOT_CONFIGURED = "Dispatcher: not configured. You can't dispatch tickets.";
// The dispatcher guide finds each value by its label: keep them fixed.
const DISPATCHER_LABELS = [
  ["QUESTION_CHANNEL", "questionChannel"],
  ["TICKET_PROJECT", "ticketProject"],
  ["READY_TICKET", "readyTicket"],
  ["DECIDERS", "deciders"],
  ["SIGNATURE", "signature"],
  ["QUESTION_TICKET", "questionTicket"],
  ["FEEDBACK_ISSUE", "feedbackIssue"],
] as const satisfies [string, keyof DispatcherConfig][];

export function runAssistantContext(ctx: CommandContext, args: string[]): number {
  const usage = `Usage: ${ctx.form} assistant context\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const layout = layoutOf(ctx);
  ctx.projectConfig = resolveProjectConfig(layout);
  const location = layout.locations.assistantInstructionsFile;
  const content = readGuide(layout);
  const tracker = ctx.projectConfig?.config.tracker;
  const forDispatcher = readsDispatcherSettings(ctx.env);
  ctx.stdout.write(renderConventionsSection(ctx));
  ctx.stdout.write(`\n${renderWorkspaceGuidance(ctx)}`);
  ctx.stdout.write(`\n${renderAssistantSettings(ctx)}`);
  if (tracker !== undefined) ctx.stdout.write(`\n${renderTracker(tracker)}`);
  if (forDispatcher) ctx.stdout.write(`\n${renderDispatcherSettings(ctx)}`);
  if (content !== undefined) ctx.stdout.write(`\n${renderGuideBlock(location, content)}`);
  return 0;
}

// Step 1 of the `change` guide cites the line by its label: keep it fixed.
function renderAssistantSettings(ctx: CommandContext): string {
  const settings = resolveAssistantSettings(ctx.projectConfig?.config);
  const line = `Work without a ticket: ${newTicketInstruction(settings)}`;
  return ["# Assistant Settings", "", line, ""].join("\n");
}

function newTicketInstruction({ newTicket }: Required<AssistantConfig>): string {
  switch (newTicket) {
    case "ask":
      return "ask the user for the ticket ID. With access to the tracker, offer to create the ticket there.";
    case "tracker":
      return "create the ticket in the tracker. Without access to the tracker, ask the user for the ticket ID.";
    case "side":
      return "reserve a side ticket.";
  }
}

function renderTracker(tracker: TrackerConfig): string {
  const { platform, cli, scope } = tracker;
  const launcher = cli === undefined ? "" : ` Run \`${onOneLine(cli)}\` in place of its CLI.`;
  const lines = [
    `Platform: ${onOneLine(platform)}.${launcher}`,
    ...(scope === undefined ? [] : [`Scope: ${onOneLine(scope)}`]),
    ...renderStatuses(tracker),
  ];
  return ["# Tracker", "", ...lines, ""].join("\n");
}

function renderStatuses({ statuses = {} }: TrackerConfig): string[] {
  const names = [
    { status: "To do", name: statuses.todo },
    { status: "In progress", name: statuses.inProgress },
    { status: "review", name: statuses.review },
  ].flatMap(({ status, name }) =>
    name === undefined ? [] : [`${status} is \`${onOneLine(name)}\``],
  );
  return names.length === 0 ? [] : [`Statuses: ${names.join(", ")}.`];
}

// The labels and the values that the guides read take one line each: a line break in a setting
// would cut its value.
function onOneLine(text: string): string {
  const lines = text.split(/[\r\n]/).map((line) => line.trim());
  return lines.filter((line) => line !== "").join(" ");
}

// The dispatcher guide finds the orange flags and the instructions by their headings: keep them
// fixed.
function renderDispatcherSettings(ctx: CommandContext): string {
  const settings = resolveDispatcherSettings(ctx.projectConfig?.config);
  const lines = settings === undefined ? [NOT_CONFIGURED] : configuredLines(settings);
  return ["# Dispatcher Settings", "", ...lines, ""].join("\n");
}

function configuredLines(settings: DispatcherSettings): string[] {
  const { orangeFlags = [], instructions = [] } = settings;
  return [
    ...DISPATCHER_LABELS.map(
      ([label, property]) => `${label}: ${onOneLine(settings[property] ?? "none.")}`,
    ),
    "",
    ...(orangeFlags.length === 0
      ? []
      : ["Orange flags of the start place:", "", ...listItems(orangeFlags), ""]),
    "Instructions for the dispatcher:",
    "",
    ...listItems([...dispatcherInstructions(settings), ...instructions]),
  ];
}

function listItems(texts: string[]): string[] {
  return texts.map((text) => `- ${onOneLine(text)}`);
}

// Without a limit, no instruction mentions one.
function dispatcherInstructions(settings: DispatcherSettings): string[] {
  const { maxParallelAssistants, autoMerge } = settings;
  const merge = autoMerge
    ? "Merge a finished PR/MR yourself when it raises no orange flag."
    : "Do not merge a PR/MR yourself, unless the user asks you to.";
  if (maxParallelAssistants === undefined) return [merge];
  const assistants = maxParallelAssistants === 1 ? "assistant" : "assistants";
  return [`Run at most ${maxParallelAssistants} ${assistants} in parallel.`, merge];
}

/** The trimmed guide, or `undefined` when the file is missing or blank. */
function readGuide(layout: ProjectLayout): string | undefined {
  const location = layout.locations.assistantInstructionsFile;
  assertInstructionsInRoot(layout);
  if (!location.exists) return;
  const content = readInstructions(location.path).trimEnd();
  return content.length === 0 ? undefined : content;
}

function renderGuideBlock(location: ItemLocation, content: string): string {
  return [
    "# Project Assistant Instructions",
    "",
    `<assistant-instructions scope="project" file="${location.path}">`,
    content,
    "</assistant-instructions>",
    "",
  ].join("\n");
}
