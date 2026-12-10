import type { AgentToolResult, MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { BackgroundInput, BackgroundResult } from "./background-tool.js";
import type { NoticeDetails } from "./completion.js";
import type { JobMetadata } from "./jobs.js";
import { sanitize } from "./output-buffer.js";
import type { SubagentInput } from "./run.js";

type LineJob = Pick<
  JobMetadata,
  "id" | "kind" | "label" | "status" | "exitCode" | "signal" | "error" | "command" | "agent"
>;

// Every displayed text passes through `sanitize`, including details this extension built: Pi hooks
// can replace them.
export function renderCall(args: BackgroundInput): Text {
  const target = callTarget(args);
  const text = `background ${args.action}${target === undefined ? "" : ` ${target}`}`;
  return new Text(truncateToWidth(sanitize(text), 100), 0, 0);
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
  const text = isError
    ? (firstText(result) ?? "Background action failed.")
    : resultText(result.details, expanded);
  return new Text(sanitize(text), 0, 0);
}

function firstText(result: AgentToolResult<unknown>): string | undefined {
  const block = result.content.find((content) => content.type === "text");
  if (block?.type === "text") return block.text;
}

function resultText(data: BackgroundResult, expanded: boolean): string {
  const line = (job: LineJob) => jobLine(job, expanded);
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

function jobLine(job: LineJob, expanded: boolean): string {
  const handle = expanded ? job.id : job.id.slice(0, 8);
  const name =
    job.kind === "subagent"
      ? [job.agent, job.label].filter((part) => part !== undefined).join(" ")
      : (job.label ?? job.command?.split("\n")[0]);
  const outcome =
    job.signal !== undefined
      ? ` (signal ${job.signal})`
      : job.exitCode !== undefined
        ? ` (exit ${job.exitCode})`
        : "";
  const error = job.error === undefined ? "" : `: ${job.error}`;
  return `${job.status}${outcome} ${handle}${name === undefined ? "" : ` ${name}`}${error}`;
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
  const lines = message.details.jobs.map((job) => jobLine(job, expanded));
  box.addChild(new Text(theme.fg("customMessageText", sanitize(lines.join("\n"))), 0, 0));
  return box;
}

export function renderSubagentCall(args: SubagentInput): Text {
  // Arguments stream in, so the task can still be absent.
  const parts = ["subagent", args.agent, args.task?.split("\n")[0]];
  const text = parts.filter((part) => part !== undefined).join(" ");
  return new Text(truncateToWidth(sanitize(text), 100), 0, 0);
}

export function renderSubagentResult(result: AgentToolResult<unknown>, expanded: boolean): Text {
  const text = firstText(result) ?? "Subagent finished.";
  return new Text(sanitize(expanded ? text : text.split("\n").slice(0, 8).join("\n")), 0, 0);
}
