import {
  type DispatcherSettings,
  resolveDispatcherSettings,
} from "../assistant/dispatcher-settings.js";
import type { CommandContext } from "../context.js";
import { renderConventionsSection } from "../conventions.js";
import { readInstructions } from "../instructions.js";
import { parseBareCommandArgs } from "../parse-args.js";
import { resolveProjectConfig } from "../project-config.js";
import {
  assertInstructionsInRoot,
  type ItemLocation,
  layoutOf,
  type ProjectLayout,
} from "../project-layout.js";
import { renderWorkspaceGuidance } from "../workspace-guidance.js";

const NOT_CONFIGURED = "Dispatcher: not configured. You can't dispatch tickets.";

export function runAssistantContext(ctx: CommandContext, args: string[]): number {
  const usage = `Usage: ${ctx.form} assistant context\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const layout = layoutOf(ctx);
  ctx.projectConfig = resolveProjectConfig(layout);
  const location = layout.locations.assistantInstructionsFile;
  const content = readGuide(layout);
  ctx.stdout.write(renderConventionsSection(ctx));
  ctx.stdout.write(`\n${renderWorkspaceGuidance(ctx)}`);
  ctx.stdout.write(`\n${renderDispatcherSettings(ctx)}`);
  if (content !== undefined) ctx.stdout.write(`\n${renderGuideBlock(location, content)}`);
  return 0;
}

// Every assistant reads this section, in every project: without settings, it stays one short line.
// The dispatcher guide finds each value by label: keep the labels fixed.
function renderDispatcherSettings(ctx: CommandContext): string {
  const settings = resolveDispatcherSettings(ctx.projectConfig?.config);
  const lines = settings === undefined ? [NOT_CONFIGURED] : configuredLines(settings);
  return ["# Dispatcher Settings", "", ...lines, ""].join("\n");
}

function configuredLines(settings: DispatcherSettings): string[] {
  const { maxParallelTickets } = settings;
  const limit =
    maxParallelTickets === undefined
      ? "no limit on parallel tickets"
      : `at most ${maxParallelTickets} tickets in parallel`;
  const autoMerge = settings.autoMerge ? "enabled" : "disabled";
  return [
    `QUESTION_CHANNEL: ${onOneLine(settings.questionChannel ?? "none.")}`,
    `TICKET_PROJECT: ${onOneLine(settings.ticketProject ?? "none.")}`,
    `SPEC_REQUEST: ${onOneLine(settings.specRequest)}`,
    `SPEC_READY: ${onOneLine(settings.specReady)}`,
    `Dispatcher: ${limit}; auto-merge ${autoMerge}.`,
  ];
}

// The guide reads one line per label: a line break in a setting would cut its value.
function onOneLine(text: string): string {
  const lines = text.split(/[\r\n]/).map((line) => line.trim());
  return lines.filter((line) => line !== "").join(" ");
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
