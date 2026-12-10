import type { AgentToolResult, MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { BackgroundInput, BackgroundResult } from "./background-tool.js";
import type { NoticeDetails } from "./completion.js";
import type { JobMetadata } from "./jobs.js";

type LineJob = Pick<JobMetadata, "id" | "label" | "status" | "exitCode" | "signal" | "error">;

export function renderCall(args: BackgroundInput): Text {
  const target = callTarget(args);
  const text = `background ${args.action}${target === undefined ? "" : ` ${target}`}`;
  return new Text(truncateToWidth(displayable(text), 100), 0, 0);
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
    const text = block?.type === "text" ? block.text : "Background action failed.";
    return new Text(displayable(text), 0, 0);
  }
  return new Text(displayable(resultText(result.details, expanded)), 0, 0);
}

function resultText(data: BackgroundResult, expanded: boolean): string {
  const line = (job: JobMetadata) => jobLine(job, job.command.split("\n")[0], expanded);
  if (data.action === "list")
    return data.jobs.length === 0 ? "No background jobs." : data.jobs.map(line).join("\n");
  if (data.action === "clear") return `Cleared ${data.id.slice(0, 8)}.`;
  if (data.action === "wait") {
    const lines = data.jobs.map(line);
    lines.push(`${data.timedOut ? "Timed out. " : ""}${data.running.length} still running.`);
    return lines.join("\n");
  }
  if (data.action === "output") {
    const log = expanded ? data.output : data.output.split("\n").slice(-8).join("\n");
    return `${line(data.job)}\n${log}`;
  }
  return line(data.job);
}

function jobLine(job: LineJob, fallbackName: string | undefined, expanded: boolean): string {
  const handle = expanded ? job.id : job.id.slice(0, 8);
  const name = job.label ?? fallbackName;
  const exit =
    job.signal !== undefined
      ? ` signal ${job.signal}`
      : job.exitCode !== undefined
        ? ` exit ${job.exitCode}`
        : "";
  const error = job.error === undefined ? "" : `: ${job.error}`;
  return `${job.status} ${handle}${name === undefined ? "" : ` ${name}`}${exit}${error}`;
}

// Drawn like Pi's own custom messages: a labelled box, one line per job.
export function renderNotice(
  message: { details?: NoticeDetails },
  { expanded, outputPad }: MessageRenderOptions,
  theme: Theme,
): Box | undefined {
  if (!message.details) return;
  const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));
  box.addChild(new Text(theme.fg("customMessageLabel", theme.bold("[background]")), 0, 0));
  const lines = message.details.jobs.map((job) => jobLine(job, undefined, expanded));
  box.addChild(new Text(theme.fg("customMessageText", displayable(lines.join("\n"))), 0, 0));
  return box;
}

// Pi's TUI passes terminal controls through; previews of commands, labels, errors and output
// must not drive the terminal.
function displayable(text: string): string {
  return text.replace(/(?![\n\t])\p{Cc}/gu, "");
}
