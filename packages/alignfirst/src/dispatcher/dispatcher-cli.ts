import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { isNodeError } from "../errors.js";
import { sendMessage } from "../message/send-message.js";
import { readMessageInput } from "../message-input.js";
import { parseBareCommandArgs, parseCommandArgs } from "../parse-args.js";
import { liveLockHolder } from "../pid-lock.js";
import { isSameProcess } from "../process-probe.js";
import { withStoreDatabase } from "../store/database.js";
import { runAssistantChild, runProbeChild, runTurnChild } from "./children.js";
import { DEFAULT_LOG_LINES, showLog } from "./session-log.js";
import { dispatcherLockPath, requireDispatcher } from "./start-place.js";
import { showStats } from "./stats.js";
import { showStatus } from "./status.js";
import { runSupervisor } from "./supervisor.js";

// The supervisor gives its children 20 seconds, then kills them.
const STOP_TIMEOUT_MS = 60_000;
const STOP_PROBE_MS = 100;

export async function runDispatcher(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const usage = dispatcherUsage(ctx.form);
  try {
    switch (command) {
      case "run":
        return await runCommand(ctx, rest, usage);
      case "stop":
        return await stopCommand(ctx, rest, usage);
      case "status":
        return await readCommand(ctx, rest, usage, showStatus);
      case "send":
        return await sendCommand(ctx, rest, usage);
      case "stats":
        return await readCommand(ctx, rest, usage, showStats);
      case "logs":
        return await logsCommand(ctx, rest, usage);
      case "__turn":
        return await runTurnChild(ctx, rest);
      case "__probe":
        return await runProbeChild(ctx, rest);
      case "__assistant":
        return await runAssistantChild(ctx, rest);
      case "--help":
      case "-h":
        parseBareCommandArgs(ctx, args, usage);
        return 0;
      default:
        throw new CliError(`Unknown or missing dispatcher command.\n\n${usage}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function dispatcherUsage(form: string): string {
  return `Usage:
  ${form} dispatcher run [--profile <name>] [--model <model>] [--effort <level>]
      [--message "..." | --message-file <path|->]
  ${form} dispatcher stop
  ${form} dispatcher status [--json]
  ${form} dispatcher send (--message "..." | --message-file <path|->)
  ${form} dispatcher stats [--json]
  ${form} dispatcher logs [--session <id>] [--lines <n>]

A dispatcher hands tickets to assistants and tracks them. Each command applies to the dispatcher of
the main worktree of the working directory: its start place. A start place has one dispatcher, and a
second run there is refused while the first one runs.

run supervises the dispatcher in the foreground, until it reports that its scope is done, or until a
stop. It gives the dispatcher a turn when an assistant ends, a watch reports an event or a message
waits in the inbox of the dispatcher, and runs the assistants that it queues. It prints what happens,
with the session file of each run, then the final report. The same text goes to the log of the
dispatcher session: one file per session, deleted 90 days after its end. The message given to run is
the request. Without one, the messages of the inbox are, and with an empty inbox the scope is the
tracker. After a stop or a failure, run continues the loop, and the message joins it. It needs a
dispatcher section in the alignfirst.json of the start place. --profile, --model and --effort select
what the dispatcher runs on, as for \`${form} assistant new\`. In a terminal, outside any coding
agent, --profile is required. A closed terminal stops run, even under nohup. A long run belongs in a
service, such as a systemd unit with --profile, or in tmux.

A failed turn is retried up to three times, after 1, 5 and 15 minutes, while the assistants keep
running. An expired login, a refused launch or a turn that a signal stopped ends run at once.

A usage limit is waited out instead. It refuses a profile and a model together: run holds the turn
and the queued assistants on that pair, and starts the others. An assistant that a limit refused
returns to the queue, and starts again once the limit is lifted. During the wait, run probes the
pair with one short prompt, outside any session:
  - every 15 minutes for 5 hours, from the first refusal;
  - every 6 hours up to 7 days;
  - every week up to 35 days;
  - 2 minutes after the reset that the coding agent announces, as Claude Code does.
A probe that fails for another reason is retried after 1, 5 and 15 minutes. A probe that passes
ends the wait. After the last probe, run ends when the limit holds the turn. Otherwise, the held
assistants end as failed, and the dispatcher gets their events. The wait outlasts run: the next run
starts with a probe.

stop ends the supervisor, its turn and its assistants. The next run continues the loop.
status prints whether the dispatcher runs, its session with the path of its log, its open waits with
their attempts, its tickets, its queued assistants and those that a usage limit holds, its running
assistants, its pending events, the unread messages of its inbox without their text, and the messages
it received since its request.
send is the shortcut of \`${form} message send --dispatcher .\`. The message waits in the inbox of the
dispatcher until a turn takes it. It starts at once the retry and the probes that the waits plan. A
retry that it starts counts among the three. \`${form} message --help\` tells the rest: how to cancel
a message, or to open a discussion.
stats prints the tickets, the turns, the resumes and the path of the log of each dispatcher session.
logs prints the last ${DEFAULT_LOG_LINES} lines of the log of the current session, or of the last one. --session gives
another session, by the number that status and stats print, and --lines another number of lines.

A terminal, a cron and an interactive coding-agent session may run every command, and an OpenClaw
session every one but run. A dispatcher session gets status, stats and logs. An assistant on a
ticket and a coding agent launched by \`${form} code\` get none.
`;
}

async function runCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        profile: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        message: { type: "string", short: "m" },
        "message-file": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const { profile, model, effort } = values;
  const message = readMessageInput(ctx.cwd, values.message, values["message-file"]);
  assertNotBlank(message);
  return runSupervisor(ctx, { profile, model, effort, message });
}

function assertNotBlank(message: string | undefined): void {
  if (message?.trim() === "") throw new CliError("Error: the message is blank.");
}

async function stopCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  if (parseBareCommandArgs(ctx, args, usage)) return 0;
  const { id, startPath } = await withStoreDatabase(ctx.alignfirstHome, (database) =>
    requireDispatcher(ctx, database),
  );
  const lockPath = dispatcherLockPath(ctx.alignfirstHome, id);
  const holder = liveLockHolder(lockPath);
  if (holder === undefined) {
    ctx.stdout.write(`No supervisor runs in ${startPath}.\n`);
    return 0;
  }
  const { pid, startTime } = holder;
  if (!isSameProcess(pid, startTime)) {
    throw new CliError(
      `Error: nothing proves that the process ${pid} is the supervisor of ${startPath}, so it was ` +
        `left alone. If it is the supervisor, stop it in its terminal. Otherwise, delete ${lockPath}.`,
    );
  }
  await terminate(pid, lockPath);
  ctx.stdout.write(
    `Dispatcher ${id} stopped. The next \`${ctx.form} dispatcher run\` continues its loop.\n`,
  );
  return 0;
}

// The supervisor releases its lock at the very end. That also tells the end of a process that its
// parent has not reaped, which still looks alive.
async function terminate(pid: number, lockPath: string): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (isNodeError(error) && error.code === "ESRCH") return;
    throw error;
  }
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (liveLockHolder(lockPath)?.pid === pid) {
    if (Date.now() >= deadline) {
      throw new CliError(
        `Error: the supervisor still runs after ${STOP_TIMEOUT_MS / 1000} s (pid ${pid}).`,
      );
    }
    await sleep(STOP_PROBE_MS);
  }
}

async function readCommand(
  ctx: CommandContext,
  args: string[],
  usage: string,
  show: (ctx: CommandContext, json: boolean) => Promise<void>,
): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) ctx.stdout.write(usage);
  else await show(ctx, values.json);
  return 0;
}

async function logsCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        session: { type: "string" },
        lines: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) ctx.stdout.write(usage);
  else
    await showLog(ctx, {
      session: parseCount("--session", values.session),
      lines: parseCount("--lines", values.lines) ?? DEFAULT_LOG_LINES,
    });
  return 0;
}

function parseCount(option: string, value: string | undefined): number | undefined {
  if (value === undefined) return;
  if (/^[1-9]\d{0,14}$/.test(value)) return Number(value);
  throw new CliError(`Error: ${option} must be a positive integer.`);
}

async function sendCommand(ctx: CommandContext, args: string[], usage: string): Promise<number> {
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        message: { type: "string", short: "m" },
        "message-file": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const message = readMessageInput(ctx.cwd, values.message, values["message-file"]);
  if (message === undefined) throw new CliError("Error: --message or --message-file is required.");
  assertNotBlank(message);
  await sendMessage(ctx, { target: { kind: "dispatcher", path: "." }, body: message });
  return 0;
}
