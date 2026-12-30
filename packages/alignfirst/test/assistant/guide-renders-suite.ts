import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import { resolveAssistantHarness } from "../../src/assistant/harness.js";
import { type ActiveBlocks, sessionFactsOf } from "../../src/assistant/guide/render-template.js";
import { servedPlaybookTopics } from "../../src/assistant/guide/topics.js";
import type { Platform } from "../../src/harness/harness.js";
import { isSurface, SURFACES, type Surface } from "../../src/harness/openclaw/surfaces.js";
import { NPX_ENV, writeSettings } from "../helpers.js";
import {
  type Fixture,
  makeFixture,
  runAlignfirst,
  useProjectFixtures,
} from "../project/fixtures.js";

// What the supervisor of a dispatcher adds to the environment of an assistant that it runs.
const DISPATCHED = { ALIGNFIRST_DISPATCHED: "1" };
export const CODING_AGENT_VARIANTS: Variant[] = [
  { platform: "codingAgent", label: "codingAgent claude", env: { CLAUDECODE: "1" } },
  { platform: "codingAgent", label: "codingAgent codex", env: { CODEX_THREAD_ID: "thread" } },
  { platform: "codingAgent", label: "codingAgent pi", env: { PI_CODING_AGENT: "true" } },
  { platform: "codingAgent", label: "codingAgent agy", env: { ANTIGRAVITY_AGENT: "1" } },
  { platform: "codingAgent", label: "codingAgent grok", env: { GROK_AGENT: "1" } },
  {
    platform: "codingAgent",
    label: "codingAgent claude non-interactive",
    env: { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" },
  },
  {
    platform: "codingAgent",
    label: "codingAgent claude non-interactive dispatched",
    env: { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ...DISPATCHED },
  },
  {
    platform: "codingAgent",
    label: "codingAgent claude non-interactive dispatcher",
    env: { CLAUDECODE: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ALIGNFIRST_DISPATCHER: "1" },
  },
  {
    platform: "codingAgent",
    label: "codingAgent pi non-interactive",
    env: { PI_CODING_AGENT: "true", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" },
  },
  {
    platform: "codingAgent",
    label: "codingAgent pi non-interactive dispatched",
    env: { PI_CODING_AGENT: "true", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ...DISPATCHED },
  },
  {
    platform: "codingAgent",
    label: "codingAgent pi non-interactive dispatcher",
    env: {
      PI_CODING_AGENT: "true",
      ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4",
      ALIGNFIRST_DISPATCHER: "1",
    },
  },
  {
    platform: "codingAgent",
    label: "codingAgent agy non-interactive",
    env: { ANTIGRAVITY_AGENT: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" },
  },
  {
    platform: "codingAgent",
    label: "codingAgent agy non-interactive dispatched",
    env: { ANTIGRAVITY_AGENT: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ...DISPATCHED },
  },
  {
    platform: "codingAgent",
    label: "codingAgent agy non-interactive dispatcher",
    env: {
      ANTIGRAVITY_AGENT: "1",
      ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4",
      ALIGNFIRST_DISPATCHER: "1",
    },
  },
  {
    platform: "codingAgent",
    label: "codingAgent grok non-interactive",
    env: { GROK_AGENT: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" },
  },
  {
    platform: "codingAgent",
    label: "codingAgent grok non-interactive dispatched",
    env: { GROK_AGENT: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ...DISPATCHED },
  },
  {
    platform: "codingAgent",
    label: "codingAgent grok non-interactive dispatcher",
    env: { GROK_AGENT: "1", ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ALIGNFIRST_DISPATCHER: "1" },
  },
];
export const OPENCLAW_VARIANTS: Variant[] = [
  { platform: "openclaw", label: "openclaw", env: { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" } },
  ...SURFACES.map(
    (surface): Variant => ({
      platform: "openclaw",
      surface,
      label: `openclaw ${surface}`,
      env: { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" },
    }),
  ),
];

// A harness shows a command's output inline only up to a cap; past it, the assistant reads a fragment.
const SIZE_LIMITS: Record<Platform, number> = { codingAgent: 25_000, openclaw: 40_000 };

// One named profile per agent harness, so `guide code` prints its largest profile table.
const CODING_PROFILES = {
  work: {
    harness: "claude",
    default: true,
    defaultModel: "opus",
    modelAliases: { fast: "model-a" },
  },
  "codex-main": { harness: "codex", defaultEffort: "high" },
  local: { harness: "pi", modelAliases: { quick: "provider/model-b" } },
  gemini: { harness: "agy" },
  xai: { harness: "grok" },
};
// With `awareness`, so that the limits bound the larger renders.
const SETTINGS = {
  awareness: true,
  project: { root: "~/projects" },
  code: { fallbackProfile: "work", profiles: CODING_PROFILES },
};
const GUIDE_CALL = /`npx -y alignfirst assistant guide(?: --channel (\w+))?(?: ([a-z-]+))?`/g;
// A link to a README, or the words "package README".
const README_POINTER = /README\.md[#)]|package READMEs?/i;
const FORK_LINES = fileURLToPath(new URL("./fork-lines.txt", import.meta.url));

interface Render {
  variant: Variant;
  // The arguments of `alignfirst assistant guide`.
  args: string[];
  stdout: string;
}

export interface Variant {
  platform: Platform;
  // Absent for a coding agent, and for the OpenClaw guides that take no `--channel`.
  surface?: Surface;
  label: string;
  env: NodeJS.ProcessEnv;
}

// Renders every guide of the variants, then checks the renders.
export function describeRenderedGuides(variants: Variant[]): void {
  const renders: Render[] = [];

  useProjectFixtures();

  describe("rendered guides", () => {
    beforeAll(async () => {
      const fixture = makeFixture();
      writeSettings(fixture.home, SETTINGS);
      for (const variant of variants) {
        for (const args of guideArgsOf(variant)) {
          renders.push(await renderGuide(fixture, variant, args));
        }
      }
    });

    it("stay under the size limit of their platform", () => {
      const offenders = renders
        .filter(({ variant, stdout }) => stdout.length >= SIZE_LIMITS[variant.platform])
        .map((render) => {
          const limit = SIZE_LIMITS[render.variant.platform];
          return `${nameOf(render)}: ${render.stdout.length} characters, limit ${limit}`;
        });
      expect(offenders).toEqual([]);
    });

    it("leave no placeholder and no block marker", () => {
      const offenders = renders.filter(({ stdout }) => stdout.includes("{{")).map(nameOf);
      expect(offenders).toEqual([]);
    });

    it("point to no README", () => {
      const offenders = renders.filter(({ stdout }) => README_POINTER.test(stdout)).map(nameOf);
      expect(offenders).toEqual([]);
    });

    // The role of a non-interactive run selects its entry guides and nothing else: a guide that
    // read it would give two texts to the assistants of one project.
    it("render the same text with and without the dispatcher role, except the entry guide", () => {
      const offenders = renders
        .filter(({ variant, args }) => variant.env.ALIGNFIRST_DISPATCHER === "1" && args.length > 0)
        .filter((render) => differsWithoutRole(render, renders))
        .map(nameOf);
      expect(offenders).toEqual([]);
    });

    // The guides hold one text: a line that one mode alone holds gives its assistant another act
    // than the other's, so each such line is a reviewed entry of the inventory. So is a line that
    // an assistant holds only with, or only without, a dispatcher that follows its comments.
    it.each(variants.filter(isNonInteractiveAssistant))(
      "differ from their interactive and dispatched renders by the inventoried lines alone ($label)",
      (variant) => {
        const inventory = readFileSync(FORK_LINES, "utf-8");
        expect(formatInventory(forkLinesOf(variant, renders))).toBe(inventory);
      },
    );

    it("name only the guide topics served in their context", () => {
      const offenders = renders.flatMap((render) =>
        [...render.stdout.matchAll(GUIDE_CALL)]
          .filter(([, channel, topic]) => !isServed(topic, channel, render.variant))
          .map(([call]) => `${nameOf(render)}: ${call}`),
      );
      expect(offenders).toEqual([]);
    });
  });
}

// The run without the role is served every guide of the run with it, except the dispatcher guide,
// and the playbook alone: its `working-session` render starts with that playbook.
function differsWithoutRole(render: Render, renders: Render[]): boolean {
  const { ALIGNFIRST_DISPATCHER: _role, ...env } = render.variant.env;
  const [topic] = render.args;
  if (topic === "dispatcher") return false;
  if (topic !== "playbook") return counterpartOf(render, env, renders)?.stdout !== render.stdout;
  const workingSession = counterpartOf({ ...render, args: ["working-session"] }, env, renders);
  return workingSession?.stdout.startsWith(`${render.stdout.trimEnd()}\n\n`) !== true;
}

// The render of the same guide under another environment.
function counterpartOf(
  render: Render,
  env: NodeJS.ProcessEnv,
  renders: Render[],
): Render | undefined {
  return renders.find(
    ({ variant, args }) =>
      isDeepStrictEqual(variant.env, env) && isDeepStrictEqual(args, render.args),
  );
}

// A dispatched variant has no interactive counterpart: its undispatched one compares with it.
function isNonInteractiveAssistant({ env }: Variant): boolean {
  return (
    env.ALIGNFIRST_ASSISTANT_ID !== undefined &&
    env.ALIGNFIRST_DISPATCHER === undefined &&
    env.ALIGNFIRST_DISPATCHED === undefined
  );
}

// The lines that one mode alone holds, by guide and mode, for a non-interactive variant against
// its interactive counterpart, then against its dispatched one.
function forkLinesOf(variant: Variant, renders: Render[]): Map<string, Set<string>> {
  const { ALIGNFIRST_ASSISTANT_ID: _id, ...interactiveEnv } = variant.env;
  const dispatchedEnv = { ...variant.env, ...DISPATCHED };
  const linesBySection = new Map<string, Set<string>>();
  for (const render of renders.filter((render) => render.variant === variant)) {
    const guide = render.args[0] ?? "entry";
    const interactive = requireCounterpart(render, interactiveEnv, renders, "interactive");
    addOwnLines(linesBySection, `${guide}, interactive`, interactive, render);
    addOwnLines(linesBySection, `${guide}, non-interactive`, render, interactive);
    const dispatched = requireCounterpart(render, dispatchedEnv, renders, "dispatched");
    addOwnLines(linesBySection, `${guide}, undispatched`, render, dispatched);
    addOwnLines(linesBySection, `${guide}, dispatched`, dispatched, render);
  }
  return linesBySection;
}

function requireCounterpart(
  render: Render,
  env: NodeJS.ProcessEnv,
  renders: Render[],
  mode: string,
): Render {
  const counterpart = counterpartOf(render, env, renders);
  if (counterpart === undefined) throw new Error(`${nameOf(render)} has no ${mode} render`);
  return counterpart;
}

function addOwnLines(
  linesBySection: Map<string, Set<string>>,
  section: string,
  render: Render,
  other: Render,
): void {
  const lines = linesBySection.get(section) ?? new Set<string>();
  linesBySection.set(section, lines);
  for (const line of ownLinesOf(render, other)) lines.add(line);
}

// The lines that `render` holds beyond those of `other`, a repeated line counted each time. The
// blank lines follow the blocks, and are left out.
function ownLinesOf(render: Render, other: Render): string[] {
  const remaining = new Map<string, number>();
  for (const line of other.stdout.split("\n")) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  return render.stdout.split("\n").filter((line) => {
    const count = remaining.get(line) ?? 0;
    remaining.set(line, count - 1);
    return count <= 0 && line.trim() !== "";
  });
}

function formatInventory(linesBySection: Map<string, Set<string>>): string {
  const sections = [...linesBySection]
    .filter(([, lines]) => lines.size > 0)
    .map(([section, lines]) => [`[${section}]`, ...lines].join("\n"));
  return `${sections.join("\n\n")}\n`;
}

function guideArgsOf(variant: Variant): string[][] {
  const { platform, surface } = variant;
  if (platform === "openclaw" && surface === undefined) return [[], ["project"]];
  const channel = surface === undefined ? [] : ["--channel", surface];
  const topics = servedPlaybookTopics(activeOf(variant));
  return [
    channel,
    ...(surface === undefined ? [["project"]] : []),
    ...topics.map((topic) => [...channel, topic]),
    ...Object.keys(CODING_PROFILES).map((name) => [...channel, "code", "--profile", name]),
  ];
}

async function renderGuide(fixture: Fixture, variant: Variant, args: string[]): Promise<Render> {
  const result = await runAlignfirst(fixture, ["assistant", "guide", ...args], {
    env: { ...NPX_ENV, ...variant.env },
  });
  const render = { variant, args, stdout: result.stdout };
  if (result.code !== 0) throw new Error(`${nameOf(render)} failed: ${result.stderr}`);
  return render;
}

function nameOf({ variant, args }: Render): string {
  return `\`${["assistant", "guide", ...args].join(" ")}\` (${variant.label})`;
}

// The entry guide writes its routes literally: a call that names a surface is checked on that
// surface.
function isServed(
  topic: string | undefined,
  channel: string | undefined,
  variant: Variant,
): boolean {
  if (topic === undefined || topic === "code") return true;
  if (topic === "project") return channel === undefined;
  if (channel !== undefined && !isSurface(channel)) return false;
  const active = activeOf(variant);
  return servedPlaybookTopics({ ...active, surface: channel ?? active.surface }).includes(topic);
}

// The facts that select the topics of a variant, as `renderTopic` computes them.
function activeOf({ platform, surface, env }: Variant): ActiveBlocks {
  const { harness } = resolveAssistantHarness(env);
  return {
    platform,
    surface,
    harness: harness === "openclaw" ? undefined : harness,
    ...sessionFactsOf(env, platform),
  };
}
