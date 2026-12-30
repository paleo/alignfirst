import { parseArgs } from "node:util";

import { platformOf, resolveAssistantHarness } from "../harness.js";
import { ASSISTANT_HARNESS_VARIABLE } from "../harness-variables.js";
import { CliError } from "../../cli-error.js";
import {
  assistantProfileName,
  enabledCodingProfiles,
  resolveCodeConfig,
} from "../../code/code-config.js";
import { resolveEfforts } from "../../code/efforts.js";
import { resolveModels } from "../../code/models.js";
import { readConfigReport } from "../../commands/config.js";
import type { CommandContext } from "../../context.js";
import type { Platform } from "../../harness/harness.js";
import { isSurface, SURFACES, type Surface } from "../../harness/openclaw/surfaces.js";
import { HARNESS_IDS, type HarnessId, isCodingAgentId } from "../../harness/registry.js";
import { PROTOCOLS } from "../../protocols.js";
import { assistantSettingsOf, requireProjectRoot, ticketHandoverOf } from "../../settings.js";
import { callerAwareness } from "../caller-awareness.js";
import { renderCodeGuide } from "./code-guide.js";
import { renderGlobalInstructions } from "./global-instructions.js";
import { type ActiveBlocks, renderGuideTemplate, sessionFactsOf } from "./render-template.js";
import {
  DISPATCHER_TOPIC,
  ENTRY_TOPICS,
  PLAYBOOK,
  PLAYBOOK_ENTRY,
  PLAYBOOK_TOPICS,
  SPECIAL_TOPICS,
  servedPlaybookTopics,
  surfacesServing,
  TICKET_HANDOVER_TOPIC,
} from "./topics.js";

const PROTOCOL_TOPICS: readonly string[] = [...PROTOCOLS, "overview"];

interface GuideArgs {
  topic?: string;
  channel?: Surface;
  profile?: string;
  help: boolean;
}

// Every render reads the settings `awareness` and `ticketHandover`. Only the renders that need them
// read the `code` and `project` settings: the entry guide, for the assistant's profile, `code`, and
// those that name the projects root.
export function runAssistantGuide(ctx: CommandContext, args: string[]): number {
  const guideArgs = parseGuideArgs(args);
  if (guideArgs.help) {
    ctx.stdout.write(renderUsage(ctx.form));
    return 0;
  }
  assertRunbookTopic(guideArgs.topic, ctx.form);
  const { harness } = resolveAssistantHarness(ctx.env);
  ctx.stdout.write(`${renderTopic(guideArgs, harness, ctx)}\n`);
  return 0;
}

function parseGuideArgs(args: string[]): GuideArgs {
  const { values, positionals } = parseArgs({
    args,
    options: {
      channel: { type: "string" },
      profile: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: true,
  });
  if (positionals.length > 1) {
    throw new Error("Error: `alignfirst assistant guide` takes at most one topic.");
  }
  const [topic] = positionals;
  if (values.profile !== undefined && topic !== "code") {
    throw new Error("Error: --profile is valid only with `alignfirst assistant guide code`.");
  }
  return {
    topic,
    channel: parseChannel(values.channel),
    profile: values.profile,
    help: values.help,
  };
}

function parseChannel(value: string | undefined): Surface | undefined {
  if (value === undefined || isSurface(value)) return value;
  throw new Error(`Error: unknown --channel value "${value}". Surfaces: ${SURFACES.join(", ")}.`);
}

function renderUsage(form: string): string {
  return `Usage:
  ${form} assistant guide [--channel <slack|discord|app>] [<topic>] [--profile <name>]
  ${form} assistant guide --help

The assistant's harness selects the playbook: ${ASSISTANT_HARNESS_VARIABLE} (${HARNESS_IDS.join(", ")})
when set, else the detected coding agent, else openclaw under OPENCLAW_SHELL=exec. A recognized
coding-agent harness also selects the harness-specific text of the guides.

Without a topic, prints the entry guide; with --channel alone, the surface's playbook. When the
assistant's harness is openclaw, every playbook topic requires --channel, code defaults to
--channel app, and project rejects it. The working-session and channel-handling topics print after
the playbook, which the playbook topic prints alone.

Topics:
  code        The delegation guide for \`${form} code\`.
  project     The projects guide for \`${form} project\`.

Playbook topics, by context:
  thread (openclaw, --channel slack|discord): ${PLAYBOOK_TOPICS.thread.join(", ")}
  app (openclaw, --channel app): ${PLAYBOOK_TOPICS.app.join(", ")}
  codingAgent: ${PLAYBOOK_TOPICS.codingAgent.join(", ")}
  codingAgent, for an interactive session outside Codex: ${TICKET_HANDOVER_TOPIC}
  codingAgent, for a dispatcher session or a caller outside any harness: ${PLAYBOOK}, ${DISPATCHER_TOPIC}
`;
}

// A coding-agent protocol belongs to `<form> guide`.
function assertRunbookTopic(topic: string | undefined, form: string): void {
  if (topic === undefined || !PROTOCOL_TOPICS.includes(topic)) return;
  throw new CliError(`"${topic}" is a coding-agent protocol. Run \`${form} guide ${topic}\`.`);
}

function renderTopic(args: GuideArgs, harness: HarnessId | undefined, ctx: CommandContext): string {
  const platform = platformOf(harness);
  assertChannelUse(args, platform);
  const { topic, channel } = args;
  const active: ActiveBlocks = {
    platform,
    surface: channel,
    harness: isCodingAgentId(harness) ? harness : undefined,
    awareness: callerAwareness(ctx),
    autoHandover: ticketHandoverOf(ctx) === "auto",
    ...sessionFactsOf(ctx.env, platform),
  };
  if (topic === "project") return renderGuideTemplate("project.md", active, ctx);
  if (topic === undefined) {
    if (channel === undefined) return renderEntryGuide(active, harness, ctx);
    return renderPlaybookTemplate(PLAYBOOK, active, ctx);
  }
  if (topic === "code") return renderCodeTopic(withCodeSurface(active), ctx, args.profile);
  return renderPlaybookTopic(topic, active, ctx);
}

function assertChannelUse({ topic, channel }: GuideArgs, platform: Platform): void {
  if (platform === "codingAgent") {
    if (channel !== undefined) {
      throw new Error("Error: --channel is valid only when the assistant's harness is openclaw.");
    }
    return;
  }
  if (topic === "project") {
    if (channel !== undefined) {
      throw new Error("Error: --channel is not valid with `alignfirst assistant guide project`.");
    }
    return;
  }
  if (topic !== undefined && topic !== "code" && channel === undefined) {
    throw new Error(
      "Error: --channel is required with a playbook topic when the assistant's harness is openclaw.",
    );
  }
}

// `ENTRY_GUIDES` holds the guide commands that a codingAgent session runs first, in their order.
function renderEntryGuide(
  active: ActiveBlocks,
  harness: HarnessId | undefined,
  ctx: CommandContext,
): string {
  const entryGuide = renderPlaybookTemplate(PLAYBOOK_ENTRY, active, ctx, {
    ENTRY_GUIDES: entryTopicsOf(active)
      .map((topic) => `\`{{CMD}} assistant guide ${topic}\``)
      .join(", then "),
  });
  const profile = assistantProfileName(assistantSettingsOf(ctx), harness, ctx.env);
  const global = renderGlobalInstructions(ctx.alignfirstHome, active.platform, profile);
  return global === undefined ? entryGuide : `${entryGuide}\n\n${global}`;
}

// The topics of the role. A dispatcher reads the playbook and its guide in two calls: together,
// they outgrow one output.
function entryTopicsOf(active: ActiveBlocks): string[] {
  return active.dispatcher === true ? [PLAYBOOK, DISPATCHER_TOPIC] : ["working-session"];
}

// Operators validate profiles through `guide code` outside any session; the app surface serves them.
function withCodeSurface(active: ActiveBlocks): ActiveBlocks {
  if (active.platform !== "openclaw" || active.surface !== undefined) return active;
  return { ...active, surface: "app" };
}

function renderCodeTopic(active: ActiveBlocks, ctx: CommandContext, profile?: string): string {
  const settings = assistantSettingsOf(ctx);
  const report = readConfigReport(ctx);
  const code = resolveCodeConfig(settings, ctx, {
    project: report.assistant,
    explicit: profile,
  });
  return renderCodeGuide({
    active,
    ctx,
    harness: code.harness,
    models: resolveModels(code),
    defaultModel: code.defaultModel,
    efforts: resolveEfforts(code.harness, code.efforts),
    defaultEffort: code.defaultEffort,
    profile: code.profile,
    profiles: enabledCodingProfiles(settings),
  });
}

// An entry topic prints after the playbook.
function renderPlaybookTopic(topic: string, active: ActiveBlocks, ctx: CommandContext): string {
  assertPlaybookTopic(topic, active);
  const text = renderPlaybookTemplate(topic, active, ctx);
  if (!ENTRY_TOPICS.includes(topic)) return text;
  return `${renderPlaybookTemplate(PLAYBOOK, active, ctx)}\n\n${text}`;
}

function assertPlaybookTopic(topic: string, active: ActiveBlocks): void {
  const topics = servedPlaybookTopics(active);
  if (topics.includes(topic)) return;
  const surfaces = surfacesServing(topic);
  if (active.surface !== undefined && surfaces.length > 0) {
    throw new Error(
      `Error: guide topic "${topic}" is not served on the ${active.surface} surface. Surfaces: ${surfaces.join(", ")}.`,
    );
  }
  throw new Error(
    `Error: unknown guide topic "${topic}". Topics: ${[...SPECIAL_TOPICS, ...topics].join(", ")}.`,
  );
}

function renderPlaybookTemplate(
  name: string,
  active: ActiveBlocks,
  ctx: CommandContext,
  values: Readonly<Record<string, string>> = {},
): string {
  const template = `playbook/${name}.md`;
  if (!needsProjectsRoot(name, active)) {
    return renderGuideTemplate(template, active, ctx, values);
  }
  return renderGuideTemplate(template, active, ctx, {
    PROJECTS_ROOT: requireProjectRoot(assistantSettingsOf(ctx)).written,
    ...values,
  });
}

// Only the project-lifecycle runbook names the projects root. Under OpenClaw, every guide requires
// it: a deployment without one fails at its first guide, not at its first project creation.
function needsProjectsRoot(name: string, active: ActiveBlocks): boolean {
  return active.platform === "openclaw" || name === "project-lifecycle";
}
