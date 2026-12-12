import { resolveAssistantProjectSettings } from "../assistant/project-settings.js";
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

export function runAssistantContext(ctx: CommandContext, args: string[]): number {
  const usage = `Usage: ${ctx.form} assistant context\n`;
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const layout = layoutOf(ctx);
  ctx.projectConfig = resolveProjectConfig(layout);
  const location = layout.locations.assistantInstructionsFile;
  const content = readGuide(layout);
  ctx.stdout.write(renderConventionsSection(ctx));
  ctx.stdout.write(`\n${renderWorkspaceGuidance(ctx)}`);
  ctx.stdout.write(`\n${renderAssistantSettings(ctx)}`);
  if (content !== undefined) ctx.stdout.write(`\n${renderGuideBlock(location, content)}`);
  return 0;
}

// A non-interactive assistant reads QUESTION_CHANNEL from the first line: keep the labels fixed.
function renderAssistantSettings(ctx: CommandContext): string {
  const settings = resolveAssistantProjectSettings(ctx.projectConfig?.config);
  const autoMerge = settings.autoMerge ? "enabled" : "disabled";
  return [
    "# Assistant Settings",
    "",
    `QUESTION_CHANNEL: ${settings.questionChannel ?? "none."}`,
    `Dispatcher: at most ${settings.maxParallelTickets} tickets in parallel; auto-merge ${autoMerge}.`,
    "",
  ].join("\n");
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
