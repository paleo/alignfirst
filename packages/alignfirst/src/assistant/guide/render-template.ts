import { isOutsideHarness } from "../harness.js";
import {
  ASSISTANT_ID_VARIABLE,
  DISPATCHED_VARIABLE,
  DISPATCHER_VARIABLE,
} from "../harness-variables.js";
import { type CommandFormContext, renderCommandForm } from "../../command-form.js";
import type { Platform } from "../../harness/harness.js";
import { type CodingAgentId, codingAgent, isCodingAgentId } from "../../harness/registry.js";
import { readTemplate } from "../../templates.js";

export const SURFACES = ["slack", "discord", "app"] as const;

const PLATFORM_BLOCKS = {
  oc: "openclaw",
  codingAgent: "codingAgent",
} as const satisfies Record<string, Platform>;

const SURFACE_BLOCKS = {
  ocSlack: "slack",
  ocDiscord: "discord",
  ocApp: "app",
} as const satisfies Record<string, Surface>;

// Derived facts: `ocThread` holds on Slack and Discord; `conversation` in an app conversation and
// under codingAgent; `interactive` unless `nonInteractive` holds; `undispatched` unless `dispatched`
// holds; `handover` when `mayHandOver` holds.
const OC_THREAD = "ocThread";
const CONVERSATION = "conversation";
const AWARENESS = "awareness";
const HANDOVER = "handover";
const AUTO_HANDOVER = "autoHandover";
const SESSION_BLOCKS = ["interactive", "nonInteractive", "dispatched", "undispatched"] as const;

const MARKER = /^\{\{([#/])([A-Za-z]+)\}\}$/;

// The OpenClaw surface a guide is rendered for.
export type Surface = (typeof SURFACES)[number];

// codingAgent only.
export interface SessionFacts {
  // Started by `assistant new` or by the dispatcher supervisor: nobody answers during the run.
  nonInteractive?: boolean;
  // A turn of a dispatcher, a non-interactive run too. No block depends on it.
  dispatcher?: boolean;
  // A dispatcher started the assistant on its ticket and follows its comments.
  dispatched?: boolean;
  // No harness runs the caller, and the caller is no assistant. No block depends on it.
  outsideHarness?: boolean;
}

export interface ActiveBlocks extends SessionFacts {
  platform: Platform;
  surface?: Surface; // openclaw only
  // codingAgent only. Absent when the harness is unrecognized: every harness block then holds.
  harness?: CodingAgentId;
  // The session makes the regular check. See `callerAwareness`.
  awareness?: boolean;
  // The setting `ticketHandover` is "auto".
  autoHandover?: boolean;
}

interface OpenBlock {
  name: BlockName;
  line: number;
}

type BlockName = PlatformBlock | SurfaceBlock | CodingAgentId | typeof OC_THREAD | AnywhereBlock;
type PlatformBlock = keyof typeof PLATFORM_BLOCKS;
type SurfaceBlock = keyof typeof SURFACE_BLOCKS;
// The blocks that sit anywhere.
type AnywhereBlock =
  typeof CONVERSATION | typeof AWARENESS | typeof HANDOVER | typeof AUTO_HANDOVER | SessionBlock;
type SessionBlock = (typeof SESSION_BLOCKS)[number];

// A non-interactive assistant carries its assistant ID, and a dispatcher the dispatcher variable too.
// An assistant that a dispatcher started carries the dispatched variable instead.
export function sessionFactsOf(env: NodeJS.ProcessEnv, platform: Platform): SessionFacts {
  if (platform !== "codingAgent") return {};
  const assistantId = env[ASSISTANT_ID_VARIABLE];
  const nonInteractive = assistantId !== undefined && assistantId !== "";
  const dispatcher = nonInteractive && env[DISPATCHER_VARIABLE] === "1";
  return {
    nonInteractive,
    dispatcher,
    dispatched: nonInteractive && !dispatcher && env[DISPATCHED_VARIABLE] === "1",
    outsideHarness: !nonInteractive && isOutsideHarness(env),
  };
}

// Renders `templates/assistant/<name>`, with the guide command of the render and the background
// command among the placeholders.
export function renderGuideTemplate(
  name: string,
  active: ActiveBlocks,
  ctx: CommandFormContext,
  values: Readonly<Record<string, string>> = {},
): string {
  return renderTemplate(readTemplate(`assistant/${name}`), name, active, ctx, {
    ...guidePlaceholder(active, ctx.form),
    BACKGROUND_COMMAND_JSON: JSON.stringify(
      `${ctx.form} code new --message-file '/tmp/alignfirst-request.txt' --quiet --meta 'a20bc7c1-c056-4d07-8cc2-90fe491a6df6'`,
    ),
    ...values,
  });
}

// `{{GUIDE}}` carries the surface into every later guide call. An OpenClaw render without a surface
// has none.
function guidePlaceholder(active: ActiveBlocks, form: string): Record<string, string> {
  if (active.surface !== undefined) {
    return { GUIDE: `${form} assistant guide --channel ${active.surface}` };
  }
  return active.platform === "codingAgent" ? { GUIDE: `${form} assistant guide` } : {};
}

// Renders a template text: the blocks first, then every key of `values`, and the placeholders of
// `renderCommandForm` last: a value may hold them.
export function renderTemplate(
  text: string,
  name: string,
  active: ActiveBlocks,
  ctx: CommandFormContext,
  values: Readonly<Record<string, string>> = {},
): string {
  let rendered = renderBlocks(text, active, name);
  for (const [key, value] of Object.entries(values)) {
    rendered = rendered.replaceAll(`{{${key}}}`, () => value);
  }
  return renderCommandForm(rendered, ctx).trimEnd();
}

// A block is `{{#<name>}}` … `{{/<name>}}`, each marker alone on its line, and names a fact. A
// platform block sits at the top level. A surface block and `ocThread` never sit inside a
// `codingAgent` block. A harness block sits inside a `codingAgent` block, never inside another
// harness block. `conversation`, `awareness`, `handover`, `autoHandover`, `interactive`,
// `nonInteractive`, `dispatched` and `undispatched` sit anywhere. A line is kept when every block
// around it holds. The runs of empty lines that removed blocks leave collapse to one.
export function renderBlocks(text: string, active: ActiveBlocks, templateName: string): string {
  const kept: string[] = [];
  const open: OpenBlock[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const marker = MARKER.exec(line);
    if (marker === null) {
      if (open.every((block) => isActive(block.name, active))) kept.push(line);
      continue;
    }
    const [, kind, name] = marker;
    const lineNumber = index + 1;
    if (kind === "#") open.push(openBlock(name, lineNumber, open, templateName));
    else closeBlock(name, lineNumber, open, templateName);
  }
  const unclosed = open.at(-1);
  if (unclosed !== undefined) {
    throw blockError(templateName, unclosed.line, `block "${unclosed.name}" is not closed`);
  }
  return collapseEmptyLines(kept).join("\n");
}

function isActive(name: BlockName, active: ActiveBlocks): boolean {
  if (name === OC_THREAD) return active.surface === "slack" || active.surface === "discord";
  if (name === CONVERSATION) return active.surface === "app" || active.platform === "codingAgent";
  if (name === AWARENESS) return active.awareness === true;
  if (name === HANDOVER) return mayHandOver(active);
  if (name === AUTO_HANDOVER) return active.autoHandover === true;
  if (name === "interactive") return active.nonInteractive !== true;
  if (name === "nonInteractive") return active.nonInteractive === true;
  if (name === "dispatched") return active.dispatched === true;
  if (name === "undispatched") return active.dispatched !== true;
  if (isCodingAgentId(name)) return active.harness === undefined || active.harness === name;
  if (isPlatformBlock(name)) return active.platform === PLATFORM_BLOCKS[name];
  return active.surface === SURFACE_BLOCKS[name];
}

/**
 * An interactive coding-agent session that the end of a background command wakes: it may hand a
 * ticket over. An unrecognized harness is assumed to wake it.
 */
export function mayHandOver(active: ActiveBlocks): boolean {
  return (
    active.platform === "codingAgent" &&
    active.nonInteractive !== true &&
    (active.harness === undefined || codingAgent(active.harness).session.backgroundWake)
  );
}

function openBlock(
  name: string,
  line: number,
  open: readonly OpenBlock[],
  templateName: string,
): OpenBlock {
  const insideCodingAgent = open.some((block) => block.name === "codingAgent");
  if (isPlatformBlock(name)) {
    const outer = open.at(-1);
    if (outer !== undefined) {
      throw blockError(templateName, line, `platform block "${name}" inside "${outer.name}"`);
    }
    return { name, line };
  }
  if (isSurfaceBlock(name) || name === OC_THREAD) {
    if (insideCodingAgent) {
      const block = isSurfaceBlock(name) ? `surface block "${name}"` : `block "${name}"`;
      throw blockError(templateName, line, `${block} inside a codingAgent block`);
    }
    return { name, line };
  }
  if (isCodingAgentId(name)) {
    if (!insideCodingAgent) {
      throw blockError(templateName, line, `harness block "${name}" outside a codingAgent block`);
    }
    const outerHarness = open.find((block) => isCodingAgentId(block.name));
    if (outerHarness !== undefined) {
      throw blockError(templateName, line, `harness block "${name}" inside "${outerHarness.name}"`);
    }
    return { name, line };
  }
  if (isAnywhereBlock(name)) return { name, line };
  throw blockError(templateName, line, `unknown block "${name}"`);
}

function isAnywhereBlock(name: string): name is AnywhereBlock {
  return (
    name === CONVERSATION ||
    name === AWARENESS ||
    name === HANDOVER ||
    name === AUTO_HANDOVER ||
    isSessionBlock(name)
  );
}

function closeBlock(name: string, line: number, open: OpenBlock[], templateName: string): void {
  if (!isBlockName(name)) throw blockError(templateName, line, `unknown block "${name}"`);
  if (open.at(-1)?.name !== name) {
    throw blockError(templateName, line, `closing marker "${name}" without its block`);
  }
  open.pop();
}

function isBlockName(name: string): name is BlockName {
  return (
    isPlatformBlock(name) ||
    isSurfaceBlock(name) ||
    isCodingAgentId(name) ||
    name === OC_THREAD ||
    isAnywhereBlock(name)
  );
}

function isSessionBlock(name: string): name is SessionBlock {
  return (SESSION_BLOCKS as readonly string[]).includes(name);
}

function isPlatformBlock(name: string): name is PlatformBlock {
  return Object.hasOwn(PLATFORM_BLOCKS, name);
}

function isSurfaceBlock(name: string): name is SurfaceBlock {
  return Object.hasOwn(SURFACE_BLOCKS, name);
}

export function isSurface(name: string): name is Surface {
  return (SURFACES as readonly string[]).includes(name);
}

function blockError(templateName: string, line: number, detail: string): Error {
  return new Error(`Error: template ${templateName}, line ${line}: ${detail}.`);
}

function collapseEmptyLines(lines: string[]): string[] {
  return lines.filter((line, index) => line !== "" || lines[index - 1] !== "");
}
