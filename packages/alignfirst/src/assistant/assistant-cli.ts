import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { dispatcherSessionId } from "../caller-identity.js";
import { CliError, toCliError } from "../cli-error.js";
import { runCode } from "../code/code-cli.js";
import { runAssistantContext } from "../commands/assistant-context.js";
import type { CommandContext } from "../context.js";
import { queueAssistantRun } from "../dispatcher/queue.js";
import { listOf } from "../format.js";
import { ASSISTANT_RUNNER_IDS, HARNESS_IDS } from "../harness/registry.js";
import { runAssistantAwareness } from "./awareness.js";
import { runAssistantGuide } from "./guide/guide-cli.js";
import {
  ASSISTANT_HARNESS_VARIABLE,
  ASSISTANT_ID_VARIABLE,
  DISPATCHED_VARIABLE,
  DISPATCHER_VARIABLE,
} from "./harness-variables.js";
import { runAssistantTree } from "./tree.js";

export function runAssistant(ctx: CommandContext, args: string[]): number | Promise<number> {
  const [command, ...rest] = args;
  try {
    if (["new", "resume", "status", "tree", "awareness"].includes(command) && isHelpRequest(rest)) {
      ctx.stdout.write(assistantUsage(ctx));
      return 0;
    }
    switch (command) {
      case "guide":
        return runAssistantGuide(ctx, rest);
      case "context":
        return runAssistantContext(ctx, rest);
      case "new":
      case "resume":
        if (dispatcherSessionId(ctx.env) !== undefined) return queueAssistantRun(ctx, args);
        return runCode(ctx, args, "assistant");
      case "status":
        return runCode(ctx, args, "assistant");
      case "tree":
        return runAssistantTree(ctx, rest);
      case "awareness":
        return runAssistantAwareness(ctx, rest);
      case "--help":
      case "-h":
        ctx.stdout.write(assistantUsage(ctx));
        return 0;
      default:
        throw new CliError(`Unknown or missing assistant command.\n\n${assistantUsage(ctx)}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function isHelpRequest(args: string[]): boolean {
  return args.some((arg) => arg === "--help" || arg === "-h");
}

function assistantUsage(ctx: CommandContext): string {
  const homeLabel = alignfirstHomeLabel(ctx.alignfirstHome);
  return `Usage:
  ${ctx.form} assistant guide [--channel <slack|discord|app>] [<topic>] [--profile <name>]
  ${ctx.form} assistant context
  ${ctx.form} assistant new [--ticket <id>] (--message "..." | --message-file <path|->)
      [<run options>]
  ${ctx.form} assistant resume <sessionId> (--message "..." | --message-file <path|->)
      [<run options>]
  ${ctx.form} assistant status (<session-file> | --ticket <id> | --no-ticket | --meta <key>)
      [--result]
  ${ctx.form} assistant tree [--all] [--json]
  ${ctx.form} assistant awareness

guide prints the AlignFirst Assistant's entry guide, or the guide of a topic. context prints the
conventions, the settings and the assistant instructions of the project in the working directory.
Only a dispatcher, or a caller outside any harness, gets the dispatcher settings.

new starts a non-interactive assistant: nobody answers during its run, and its final message is
its report. resume continues one with a new message. Both run in the foreground until the
assistant ends: launch them in the harness's background facility, with --quiet and a unique
--meta, as for \`${ctx.form} code\`. status reads the durable record of an assistant run, as
\`${ctx.form} code status\` does for an agent run. tree shows the assistants this session started,
with their agents, watches and approximate memory; --all shows those of every session of the
machine. The tree counts what the CLI launched: a harness's native subagents and background
commands are invisible to it.

awareness prints two parts. The quota part has one line for each account limit that has reached 60%
of its usage and one for each quota that cannot be read, from the readings of
\`${ctx.form} code quota\`. The messages part is the output of \`${ctx.form} message check\`. A
dispatcher session and a caller without an address get the quota part alone. awareness prints
nothing when neither part has something to say. It exits with 1 when the messages cannot be read. A
coding agent launched by \`${ctx.form} code\` runs \`${ctx.form} message check\` instead.

Run options (new, resume), with their meaning in \`${ctx.form} code\`: --profile <name>,
--model <model>, --effort <level>, --quiet, --meta "...".

Inside a dispatcher session, new and resume queue the run with its run options and return at once:
the supervisor of the dispatcher starts it, and its end opens a later turn. There, new needs
--ticket, and --quiet changes nothing.

The assistant runs under --profile, else its caller's own profile (without following its
defaultAgentProfile), else the built-ins of the caller's harness.
Supported harnesses: ${listOf(ASSISTANT_RUNNER_IDS, "and")}. Under pi, it requires @alignfirst/pi-jobs in
the Pi installation; \`${ctx.form} doctor\` checks it for each pi profile. codex is refused:
\`codex exec\` exits when its turn ends, which kills the background runs an assistant depends on.

The environment of the assistant carries ${ASSISTANT_ID_VARIABLE}, its identity,
${DISPATCHER_VARIABLE}=1 for a dispatcher, and ${DISPATCHED_VARIABLE}=1 for an assistant that a
dispatcher started: the CLI knows the role of a session from them. Only
\`${ctx.form} dispatcher run\` starts a dispatcher. new and resume are refused to a coding agent
launched by \`${ctx.form} code\`, to an assistant started by new, and under OpenClaw.

The assistant's harness (${HARNESS_IDS.join(", ")}) is ${ASSISTANT_HARNESS_VARIABLE} when set, else the
detected coding agent, else openclaw under OPENCLAW_SHELL=exec. It selects the playbook.

Settings (optional): ${homeLabel}/settings.json. Each of code.profiles names a harness and its
native configuration; disabled: true hides one. For \`${ctx.form} code\`, the assistant's profile
delegates to its defaultAgentProfile, and code.fallbackProfile serves an assistant without a profile
or built-in defaults; an assistant run follows neither. See \`${ctx.form} code --help\` for the
selection order.

Global assistant instructions (optional): ${homeLabel}/ASSISTANTS.md. \`${ctx.form} assistant guide\`
prints them at the end of the entry guide. When ${homeLabel}/ASSISTANTS.<profile>.md holds text,
it replaces that file for the sessions whose assistant's profile is <profile>. A session that no
profile describes, or that several do, gets ASSISTANTS.md.
`;
}
