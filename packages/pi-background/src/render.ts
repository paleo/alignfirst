import type { AgentToolResult, MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { BackgroundInput, BackgroundResult } from "./background-tool.js";
import type { NoticeDetails } from "./completion.js";
import type { JobMetadata } from "./jobs.js";

type LineJob = Pick<JobMetadata, "status" | "exitCode" | "signal" | "error">;

export function renderCall(args: BackgroundInput): Text {
  const target = callTarget(args);
  const text = `background ${args.action}${target === undefined ? "" : ` ${target}`}`;
  return new Text(truncateToWidth(text, 100), 0, 0);
}

// Arguments stream in, so a field can still be absent.
function callTarget(args: BackgroundInput): string | undefined {
  if (args.action === "start") return args.label ?? args.command?.split("\n")[0];
  if ("id" in args) return args.id?.slice(0, 8);
}

export function renderResult(
  result: AgentToolResult<BackgroundResult>,
  expanded: boolean,
  isError: boolean,
): Text {
  if (isError) {
    const block = result.content.find((content) => content.type === "text");
    return new Text(block?.type === "text" ? block.text : "Background action failed.", 0, 0);
  }
  return new Text(resultText(result.details, expanded), 0, 0);
}

function resultText(data: BackgroundResult, expanded: boolean): string {
  if (data.action === "list")
    return data.jobs.length === 0 ? "No background jobs." : data.jobs.map(toolJobLine).join("\n");
  if (data.action === "clear") return `Cleared ${data.id.slice(0, 8)}.`;
  if (data.action === "wait") {
    const lines = data.jobs.map(toolJobLine);
    lines.push(`${data.timedOut ? "Timed out. " : ""}${data.running.length} still running.`);
    return lines.join("\n");
  }
  if (data.action === "output") {
    const log = expanded ? data.output : data.output.split("\n").slice(-8).join("\n");
    return `${toolJobLine(data.job)}\n${log}`;
  }
  return toolJobLine(data.job);
}

function toolJobLine(job: JobMetadata): string {
  return jobLine(job, job.label ?? job.command.split("\n")[0]);
}

function jobLine(job: LineJob, name: string): string {
  const exit =
    job.signal !== undefined
      ? ` signal ${job.signal}`
      : job.exitCode !== undefined
        ? ` exit ${job.exitCode}`
        : "";
  const error = job.error === undefined ? "" : `: ${job.error}`;
  return `${job.status} ${name}${exit}${error}`;
}

// Drawn like Pi's own custom messages: a labelled box, one line per job.
export function renderNotice(
  message: { details?: NoticeDetails },
  { outputPad }: MessageRenderOptions,
  theme: Theme,
): Box | undefined {
  if (!message.details) return;
  const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));
  box.addChild(new Text(theme.fg("customMessageLabel", theme.bold("[background]")), 0, 0));
  const lines = message.details.jobs.map((job) => jobLine(job, job.label ?? job.id.slice(0, 8)));
  box.addChild(new Text(theme.fg("customMessageText", lines.join("\n")), 0, 0));
  return box;
}
