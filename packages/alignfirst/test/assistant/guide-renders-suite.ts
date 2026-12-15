import { isDeepStrictEqual } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import type { Platform } from "../../src/assistant/harness.js";
import {
  type ActiveBlocks,
  isSurface,
  SURFACES,
  type Surface,
  sessionFactsOf,
} from "../../src/assistant/guide/render-template.js";
import { servedPlaybookTopics } from "../../src/assistant/guide/topics.js";
import { NPX_ENV, writeSettings } from "../helpers.js";
import {
  type Fixture,
  makeFixture,
  runAlignfirst,
  useProjectFixtures,
} from "../project/fixtures.js";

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
const SETTINGS = {
  project: { root: "~/projects" },
  code: { fallbackProfile: "work", profiles: CODING_PROFILES },
};
const GUIDE_CALL = /`npx -y alignfirst assistant guide(?: --channel (\w+))?(?: ([a-z-]+))?`/g;
// A link to a README, or the words "package README".
const README_POINTER = /README\.md[#)]|package READMEs?/i;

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

    // The role of a non-interactive run selects its entry topic and nothing else: a guide that
    // read it would give two texts to the assistants of one project.
    it("render the same text with and without the dispatcher role, except the entry guide", () => {
      const offenders = renders
        .filter(({ variant, args }) => variant.env.ALIGNFIRST_DISPATCHER === "1" && args.length > 0)
        .filter((render) => differsWithoutRole(render, renders))
        .map(nameOf);
      expect(offenders).toEqual([]);
    });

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

// The run without the role is served every guide of the run with it, except the dispatcher topic.
function differsWithoutRole(render: Render, renders: Render[]): boolean {
  const { ALIGNFIRST_DISPATCHER: _role, ...env } = render.variant.env;
  const counterpart = renders.find(
    ({ variant, args }) =>
      isDeepStrictEqual(variant.env, env) && isDeepStrictEqual(args, render.args),
  );
  if (counterpart === undefined) return render.args[0] !== "dispatcher";
  return counterpart.stdout !== render.stdout;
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

function activeOf({ platform, surface, env }: Variant): ActiveBlocks {
  return { platform, surface, ...sessionFactsOf(env, platform) };
}
