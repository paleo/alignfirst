import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { dispatcherSessionId } from "../caller-identity.js";
import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { requireDispatcher } from "../dispatcher/start-place.js";
import { findMainWorktree } from "../git.js";
import { readMessageInput } from "../message-input.js";
import { parseBareCommandArgs, parseCommandArgs } from "../parse-args.js";
import { escapeControlCharacters } from "../project/format.js";
import { withStoreDatabase } from "../store/database.js";
import type { SqliteDatabase } from "../store/sqlite.js";
import {
  addFeedback,
  addFeedbackReport,
  FEEDBACK_ABOUTS,
  type FeedbackDetail,
  type FeedbackEntry,
  type FeedbackOrigin,
  isFeedbackAbout,
  listFeedback,
  type NewFeedback,
  readFeedback,
  resolveFeedback,
} from "./feedback-store.js";

const ID_PATTERN = /^[1-9]\d*$/;

export async function runFeedback(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const usage = feedbackUsage(ctx.form);
  try {
    switch (command) {
      case "add":
        return await addCommand(ctx, rest, usage);
      case "list":
        return await listCommand(ctx, rest, usage);
      case "show":
        return await showCommand(ctx, rest, usage);
      case "mark-escalated":
        return await markEscalatedCommand(ctx, rest, usage);
      case "dismiss":
        return await dismissCommand(ctx, rest, usage);
      case "--help":
      case "-h":
        parseBareCommandArgs(ctx, args, usage);
        return 0;
      default:
        throw new CliError(`Unknown or missing feedback command.\n\n${usage}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function feedbackUsage(form: string): string {
  return `Usage:
  ${form} feedback add --project <path> --about <${FEEDBACK_ABOUTS.join("|")}>
                      --title "..." (--message "..." | --message-file <path|->) [--ticket <id>]
  ${form} feedback add --project <path> --same-as <id> [--ticket <id>]
  ${form} feedback list [--pending] [--json]
  ${form} feedback show <id>
  ${form} feedback mark-escalated <id>... --issue <url>
  ${form} feedback dismiss <id>... [--reason "..."]

Records what surprised an assistant, for the whole machine. --about names who can act on the entry:
the AlignFirst maintainers, the project's team, the administrator of the machine, or someone else.

add creates a pending entry with its first report. With --same-as, it adds a report to an existing
entry and keeps its state. It also deletes each escalated or dismissed entry without a report for
90 days.
list prints the entries of the three states, or the pending ones.
show prints an entry, its reports and its message.
mark-escalated records the issue that now carries the entries. It creates no issue.
dismiss closes entries that will not be fixed, on the user's decision.

--project names the project that a report comes from, by a path inside it: the project of the work
that met the surprise. The working directory never gives it. A path outside any repository records
no project.

An entry belongs to the project of its first report, which wrote its title and message. In a
dispatcher session, list and show serve the entries of its start place alone, and show gives only
the date of a report from elsewhere.
`;
}

async function addCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        about: { type: "string" },
        title: { type: "string" },
        message: { type: "string", short: "m" },
        "message-file": { type: "string" },
        "same-as": { type: "string" },
        project: { type: "string" },
        ticket: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const origin = originOf(ctx, values.project, nonBlank(values.ticket, "--ticket"));
  if (values["same-as"] !== undefined) {
    assertReportOptions(values);
    const id = parseId(values["same-as"]);
    await withStoreDatabase(ctx.alignfirstHome, (database) =>
      addFeedbackReport(database, id, origin),
    );
    ctx.stdout.write(`Report added to feedback ${id}.\n`);
    return 0;
  }
  const entry = parseNewFeedback(ctx, values);
  const id = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    addFeedback(database, entry, origin),
  );
  ctx.stdout.write(`Feedback ${id} added.\n`);
  return 0;
}

interface NewFeedbackOptions {
  about?: string;
  title?: string;
  message?: string;
  "message-file"?: string;
}

function assertReportOptions(options: NewFeedbackOptions): void {
  for (const option of ["about", "title", "message", "message-file"] as const) {
    if (options[option] !== undefined) {
      throw new CliError(`Error: --same-as names an existing entry: it takes no --${option}.`);
    }
  }
}

function parseNewFeedback(ctx: CommandContext, options: NewFeedbackOptions): NewFeedback {
  const { about } = options;
  if (!isFeedbackAbout(about)) {
    throw new CliError(`Error: --about is required: one of ${FEEDBACK_ABOUTS.join(", ")}.`);
  }
  const title = nonBlank(options.title, "--title");
  if (title === undefined) throw new CliError("Error: --title is required.");
  const message = readMessageInput(ctx.cwd, options.message, options["message-file"]);
  const body = nonBlank(message, "the message");
  if (body === undefined) throw new CliError("Error: --message or --message-file is required.");
  return { about, title, body };
}

function nonBlank(value: string | undefined, label: string): string | undefined {
  if (value !== undefined && value.trim() === "") throw new CliError(`Error: ${label} is blank.`);
  return value;
}

function parseId(value: string): number {
  const id = Number(value);
  if (ID_PATTERN.test(value) && Number.isSafeInteger(id)) return id;
  throw new CliError(`Error: "${value}" is not a feedback ID: a positive integer.`);
}

// A session may work on another project than the one it runs in: the report names its project.
function originOf(
  ctx: CommandContext,
  project: string | undefined,
  ticket: string | undefined,
): FeedbackOrigin {
  const named = nonBlank(project, "--project");
  if (named === undefined) {
    throw new CliError(
      "Error: --project is required: a path in the project that the report comes from. " +
        "The working directory does not give it.",
    );
  }
  const path = resolve(ctx.cwd, named);
  if (!existsSync(path)) throw new CliError(`Error: --project names no directory: ${path}.`);
  return { project: findMainWorktree(path), ticket };
}

async function listCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        pending: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const entries = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    listFeedback(database, { pendingOnly: values.pending, project: readerProject(ctx, database) }),
  );
  ctx.stdout.write(values.json ? renderJson(entries) : renderEntries(entries));
  return 0;
}

/**
 * The start place of a dispatcher session, which reads its entries alone: the issue it creates
 * carries no text recorded for another project. Any other caller reads every entry.
 */
function readerProject(ctx: CommandContext, database: SqliteDatabase): string | undefined {
  if (dispatcherSessionId(ctx.env) === undefined) return;
  return requireDispatcher(ctx, database).startPath;
}

function renderJson(entries: FeedbackEntry[]): string {
  const printed = entries.map(({ id, about, title, state, resolution, reports, createdAt }) => ({
    id,
    about,
    title,
    state,
    resolution: resolution ?? null,
    reports,
    createdAt: createdAt.toISOString(),
  }));
  return `${JSON.stringify(printed, undefined, 2)}\n`;
}

function renderEntries(entries: FeedbackEntry[]): string {
  if (entries.length === 0) return "No feedback.\n";
  return FEEDBACK_ABOUTS.map((about) => {
    const group = entries.filter((entry) => entry.about === about);
    if (group.length === 0) return "";
    return `${about}:\n${group.map((entry) => `  ${describeEntry(entry)}\n`).join("")}`;
  }).join("");
}

function describeEntry({ id, state, title, reports, resolution }: FeedbackEntry): string {
  const parts = [
    String(id),
    state,
    escapeControlCharacters(title),
    `${reports} ${reports === 1 ? "report" : "reports"}`,
  ];
  if (state === "dismissed" && resolution !== undefined) {
    parts.push(`reason: ${escapeControlCharacters(resolution)}`);
  }
  return parts.join("  ");
}

async function showCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: { help: { type: "boolean", short: "h", default: false } },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  if (positionals.length !== 1) throw new CliError("Error: show takes exactly one feedback ID.");
  const id = parseId(positionals[0]);
  const detail = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    readEntry(ctx, database, id),
  );
  ctx.stdout.write(renderDetail(detail));
  return 0;
}

function readEntry(ctx: CommandContext, database: SqliteDatabase, id: number): FeedbackDetail {
  const project = readerProject(ctx, database);
  const detail = readFeedback(database, id, project);
  if (detail !== undefined) return detail;
  if (project === undefined) throw new CliError(`Error: no feedback entry ${id}.`);
  throw new CliError(
    `Error: no feedback entry ${id} of ${project}. A dispatcher reads the entries of its start place alone.`,
  );
}

function renderDetail(detail: FeedbackDetail): string {
  const { id, about, title, state, resolution, origins, body } = detail;
  const lines = [`Feedback ${id}: ${escapeControlCharacters(title)}`, `About: ${about}`];
  lines.push(`State: ${state}`);
  if (resolution !== undefined) {
    const label = state === "escalated" ? "Issue" : "Reason";
    lines.push(`${label}: ${escapeControlCharacters(resolution)}`);
  }
  lines.push("Reports:", ...origins.map((origin) => `  ${describeOrigin(origin)}`));
  return `${lines.join("\n")}\n\n${body.trimEnd()}\n`;
}

function describeOrigin({ createdAt, project, ticket }: FeedbackOrigin): string {
  const parts = [createdAt?.toISOString() ?? "unknown date"];
  if (project !== undefined) parts.push(`project ${project}`);
  if (ticket !== undefined) parts.push(`ticket ${escapeControlCharacters(ticket)}`);
  return parts.join("  ");
}

async function markEscalatedCommand(
  ctx: CommandContext,
  args: string[],
  usage: string,
): Promise<number> {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        issue: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const ids = parseIds(positionals);
  const issue = nonBlank(values.issue, "--issue");
  if (issue === undefined) throw new CliError("Error: mark-escalated requires --issue <url>.");
  await withStoreDatabase(ctx.alignfirstHome, (database) =>
    resolveFeedback(database, ids, "escalated", issue),
  );
  ctx.stdout.write(`Escalated: ${ids.join(", ")}.\n`);
  return 0;
}

function parseIds(positionals: string[]): number[] {
  if (positionals.length === 0) throw new CliError("Error: name at least one feedback ID.");
  return [...new Set(positionals.map(parseId))];
}

async function dismissCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        reason: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const ids = parseIds(positionals);
  const reason = nonBlank(values.reason, "--reason");
  await withStoreDatabase(ctx.alignfirstHome, (database) =>
    resolveFeedback(database, ids, "dismissed", reason),
  );
  ctx.stdout.write(`Dismissed: ${ids.join(", ")}.\n`);
  return 0;
}
