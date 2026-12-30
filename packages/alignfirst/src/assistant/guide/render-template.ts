import { isOutsideHarness } from "../harness.js";
import {
  ASSISTANT_ID_VARIABLE,
  DISPATCHED_VARIABLE,
  DISPATCHER_VARIABLE,
} from "../harness-variables.js";
import { type CommandFormContext, renderCommandForm } from "../../command-form.js";
import type { Platform } from "../../harness/harness.js";
import type { Surface } from "../../harness/openclaw/surfaces.js";
import { CODING_AGENT_IDS, type CodingAgentId, codingAgent } from "../../harness/registry.js";
import { readOptionalTemplate, readTemplate } from "../../templates.js";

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
const SLOT = /^\{\{>([a-z]+(?:-[a-z]+)*)(\?)?\}\}$/;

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
  // codingAgent only. Absent when the harness is unrecognized: a slot then takes every partial.
  harness?: CodingAgentId;
  // The session makes the regular check. See `callerAwareness`.
  awareness?: boolean;
  // The setting `ticketHandover` is "auto".
  autoHandover?: boolean;
}

/** The text of a harness for a slot, or `undefined` when the harness has none. */
export type PartialReader = (harness: CodingAgentId, slot: string) => string | undefined;

interface BlockRender {
  active: ActiveBlocks;
  templateName: string;
  readPartial: PartialReader;
}

interface OpenBlock {
  name: BlockName;
  line: number;
}

interface Slot {
  name: string;
  optional: boolean;
  line: number;
}

type BlockName = PlatformBlock | SurfaceBlock | typeof OC_THREAD | AnywhereBlock;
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
// `codingAgent` block. `conversation`, `awareness`, `handover`, `autoHandover`, `interactive`,
// `nonInteractive`, `dispatched` and `undispatched` sit anywhere. A line is kept when every block
// around it holds.
//
// A slot is `{{>slot}}`, alone on its line inside a `codingAgent` block. The partial of the
// assistant's harness replaces it, or the partial of every coding agent when the harness is
// unrecognized. `{{>slot?}}` marks a slot that a harness may leave out.
//
// The runs of empty lines that removed blocks and slots leave collapse to one.
export function renderBlocks(
  text: string,
  active: ActiveBlocks,
  templateName: string,
  readPartial: PartialReader = readHarnessPartial,
): string {
  const lines = renderLines(text, [], { active, templateName, readPartial });
  return collapseEmptyLines(lines).join("\n");
}

function readHarnessPartial(harness: CodingAgentId, slot: string): string | undefined {
  return readOptionalTemplate(partialPath(harness, slot));
}

function partialPath(harness: CodingAgentId, slot: string): string {
  return `harness/${harness}/${slot}.md`;
}

// `outer` holds the blocks around the slot of a partial. It is empty for a template.
function renderLines(text: string, outer: readonly OpenBlock[], render: BlockRender): string[] {
  const { active, templateName } = render;
  const kept: string[] = [];
  const own: OpenBlock[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const lineNumber = index + 1;
    const open = [...outer, ...own];
    const isKept = open.every((block) => isActive(block.name, active));
    const slot = parseSlot(line, lineNumber);
    if (slot !== undefined) {
      assertSlotPlace(slot, outer, own, templateName);
      if (isKept) kept.push(...renderSlot(slot, open, render));
      continue;
    }
    const marker = MARKER.exec(line);
    if (marker === null) {
      if (isKept) kept.push(line);
      continue;
    }
    const [, kind, name] = marker;
    if (kind === "#") own.push(openBlock(name, lineNumber, open, templateName));
    else closeBlock(name, lineNumber, own, templateName);
  }
  const unclosed = own.at(-1);
  if (unclosed !== undefined) {
    throw blockError(templateName, unclosed.line, `block "${unclosed.name}" is not closed`);
  }
  return kept;
}

function parseSlot(text: string, line: number): Slot | undefined {
  const match = SLOT.exec(text);
  if (match === null) return;
  const [, name, optional] = match;
  return { name, optional: optional !== undefined, line };
}

function assertSlotPlace(
  { name, line }: Slot,
  outer: readonly OpenBlock[],
  own: readonly OpenBlock[],
  templateName: string,
): void {
  if (outer.length > 0) throw blockError(templateName, line, `slot "${name}" inside a partial`);
  if (!isInsideCodingAgent(own)) {
    throw blockError(templateName, line, `slot "${name}" outside a codingAgent block`);
  }
}

// The partials, one blank line apart.
function renderSlot(
  { name, optional, line }: Slot,
  open: readonly OpenBlock[],
  { active, templateName, readPartial }: BlockRender,
): string[] {
  const harnesses = active.harness === undefined ? CODING_AGENT_IDS : [active.harness];
  const partials = harnesses.flatMap((harness) => {
    const text = readPartial(harness, name);
    if (text === undefined) return [];
    const partial = { active, templateName: partialPath(harness, name), readPartial };
    return [renderLines(text.trimEnd(), open, partial)];
  });
  if (partials.length === 0 && !optional) {
    const missing = active.harness === undefined ? "" : ` ${partialPath(active.harness, name)}`;
    throw blockError(templateName, line, `slot "${name}" has no partial${missing}`);
  }
  return partials.flatMap((lines, index) => (index === 0 ? lines : ["", ...lines]));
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
  if (isPlatformBlock(name)) {
    const outer = open.at(-1);
    if (outer !== undefined) {
      throw blockError(templateName, line, `platform block "${name}" inside "${outer.name}"`);
    }
    return { name, line };
  }
  if (isSurfaceBlock(name) || name === OC_THREAD) {
    if (isInsideCodingAgent(open)) {
      const block = isSurfaceBlock(name) ? `surface block "${name}"` : `block "${name}"`;
      throw blockError(templateName, line, `${block} inside a codingAgent block`);
    }
    return { name, line };
  }
  if (isAnywhereBlock(name)) return { name, line };
  throw blockError(templateName, line, `unknown block "${name}"`);
}

function isInsideCodingAgent(open: readonly OpenBlock[]): boolean {
  return open.some((block) => block.name === "codingAgent");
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
    isPlatformBlock(name) || isSurfaceBlock(name) || name === OC_THREAD || isAnywhereBlock(name)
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

function blockError(templateName: string, line: number, detail: string): Error {
  return new Error(`Error: template ${templateName}, line ${line}: ${detail}.`);
}

function collapseEmptyLines(lines: string[]): string[] {
  return lines.filter((line, index) => line !== "" || lines[index - 1] !== "");
}
