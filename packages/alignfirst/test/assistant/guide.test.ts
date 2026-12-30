import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderCodeGuide } from "../../src/assistant/guide/code-guide.js";
import {
  type ActiveBlocks,
  renderBlocks,
  renderGuideTemplate,
  type SessionFacts,
  sessionFactsOf,
} from "../../src/assistant/guide/render-template.js";
import { PLAYBOOK_TOPICS } from "../../src/assistant/guide/topics.js";
import type { CodingAgentId } from "../../src/harness/registry.js";
import { alignfirstHomeOf, writeConfig, writeSettings } from "../helpers.js";
import {
  addInitialCommit,
  addWorktree,
  type Fixture,
  makeFixture,
  makeRepository,
  type RunOverrides,
  type RunResult,
  runAlignfirst,
  useProjectFixtures,
} from "../project/fixtures.js";

const CODING_AGENT_CONFIG = { code: { harness: "claude" } };
const CLAUDE = { ALIGNFIRST_ASSISTANT_HARNESS: "claude" };
const NON_INTERACTIVE = { ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" };
const DISPATCHER = { ...NON_INTERACTIVE, ALIGNFIRST_DISPATCHER: "1" };
const COMMAND_FORM = { form: "alignfirst", alignfirstHome: alignfirstHomeOf("/home/dev") };
const GUIDE_CALL = /`alignfirst assistant guide(?: ([a-z-]+))?`/g;

useProjectFixtures();

describe("renderCodeGuide", () => {
  it("renders the configured model list instead of the defaults", () => {
    const guide = renderCodeGuide({
      active: { platform: "codingAgent" },
      ctx: COMMAND_FORM,
      harness: "claude",
      models: ["sonnet", "haiku"],
      efforts: [],
    });
    expect(guide).toContain("sonnet");
    expect(guide).toContain("haiku");
    expect(guide).not.toContain("fable");
  });
});

describe("guide code profile table", () => {
  const PROFILE_NAMES = ["`work`", "`local`", "`off`", "`assistant`"];

  it("lists the enabled coding-agent profiles and marks the selected one", async () => {
    const fixture = makeFixture();
    writeSettings(fixture.home, {
      code: {
        fallbackProfile: "work",
        profiles: {
          work: {
            harness: "claude",
            default: true,
            defaultModel: "opus",
            modelAliases: { fast: "model-a" },
          },
          local: {
            harness: "pi",
            modelAliases: { quick: "provider/model-b" },
            efforts: ["shallow", "deep"],
            defaultEffort: "deep",
          },
          off: { harness: "codex", disabled: true },
          assistant: { harness: "openclaw", defaultAgentProfile: "work" },
        },
      },
    });
    const result = await runGuide(fixture, ["code", "--profile", "local"]);
    expect(result.code, result.stderr).toBe(0);
    const rows = result.stdout
      .split("\n")
      .filter((line) => PROFILE_NAMES.some((name) => line.startsWith(`| ${name} |`)));
    expect(rows.map((row) => row.split(" | ")[0])).toEqual(["| `work`", "| `local`"]);
    expect(rows[0]).toContain("`opus`");
    expect(rows[1]).toContain("`shallow`, `deep`");
  });
});

describe("the assistant's harness in the guide", () => {
  it("shows the guide help even with an invalid ALIGNFIRST_ASSISTANT_HARNESS", async () => {
    const result = await runGuide(makeFixture(), ["--help"], {
      env: { ALIGNFIRST_ASSISTANT_HARNESS: "openclow" },
    });
    expect(result.code, result.stderr).toBe(0);
  });
});

describe("assistant guide validation", () => {
  it("requires a configured or detected agent for the code topic only", async () => {
    const fixture = makeFixture();
    expect((await runGuide(fixture, ["code"])).code).toBe(1);
    for (const args of [[], ["working-session"]]) {
      expect((await runGuide(fixture, args)).code).toBe(0);
    }
  });

  it.each([
    ["--channel", "slack"],
    ["--channel", "slack", "project"],
    ["channel-handling"],
    ["project", "--profile", "work"],
  ])("rejects invalid arguments %j under codingAgent", async (...args) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const result = await runGuide(fixture, args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
  });
});

describe("the topics of a dispatcher", () => {
  const TOPICS = ["playbook", "dispatcher"];

  it.each([
    ["a dispatcher session", { ...CLAUDE, ...DISPATCHER }],
    ["a caller outside any harness", {}],
  ])("are served to %s", async (_name, env) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    for (const topic of TOPICS) {
      const result = await runGuide(fixture, [topic], { env });
      expect(result.code, result.stderr).toBe(0);
    }
  });

  it.each([
    ["an interactive coding-agent session", [], CLAUDE],
    ["a non-interactive assistant without the role", [], { ...CLAUDE, ...NON_INTERACTIVE }],
    ["an OpenClaw session", ["--channel", "app"], { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" }],
  ])("are unknown topics for %s", async (_name, channel, env) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, { project: { root: "~/projects" } });
    for (const topic of TOPICS) {
      const result = await runGuide(fixture, [...channel, topic], { env });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(`unknown guide topic "${topic}"`);
      expect(result.stderr).not.toMatch(new RegExp(`Topics: .*${topic}`));
    }
  });
});

describe("the topic ticket-handover", () => {
  const TOPIC = "ticket-handover";

  it.each([
    ["an interactive Claude Code session", CLAUDE],
    ["a caller outside any harness", {}],
  ])("is served to %s", async (_name, env) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const result = await runGuide(fixture, [TOPIC], { env });
    expect(result.code, result.stderr).toBe(0);
  });

  it.each([
    ["an interactive Codex session", [], { ALIGNFIRST_ASSISTANT_HARNESS: "codex" }],
    ["a non-interactive assistant", [], { ...CLAUDE, ...NON_INTERACTIVE }],
    ["an OpenClaw session", ["--channel", "app"], { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" }],
  ])("is an unknown topic for %s", async (_name, channel, env) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, { project: { root: "~/projects" } });
    const result = await runGuide(fixture, [...channel, TOPIC], { env });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`unknown guide topic "${TOPIC}"`);
    expect(result.stderr).not.toMatch(new RegExp(`Topics: .*${TOPIC}`));
  });

  // A guide that ignored the setting would have the session hand tickets over unasked.
  it.each([TOPIC, "working-session"])(
    "leaves the autoHandover text out of %s under the setting manual",
    async (topic) => {
      const fixture = makeFixture();
      writeSettings(fixture.home, { ticketHandover: "manual" });
      const result = await runGuide(fixture, [topic], { env: CLAUDE });
      expect(result.code, result.stderr).toBe(0);
      const manual = renderHandoverVariant(topic, false);
      expect(result.stdout).toContain(`${manual}\n`);
      expect(renderHandoverVariant(topic, true)).not.toBe(manual);
    },
  );

  // The "Runbooks" item is the only route to the runbook: the user's request needs it.
  it("stays named in the working-session guide under the setting manual", () => {
    expect(guideTopicsNamedIn(renderHandoverVariant("working-session", false))).toContain(TOPIC);
  });
});

describe("the entry topics", () => {
  // A dispatcher reads the playbook and its guide in two calls: together, they outgrow one output.
  it.each<[string, string, NodeJS.ProcessEnv, SessionFacts]>([
    ["working-session", "after the playbook", {}, {}],
    ["dispatcher", "alone", DISPATCHER, { nonInteractive: true, dispatcher: true }],
    ["playbook", "alone", DISPATCHER, { nonInteractive: true, dispatcher: true }],
  ])("print %s %s", async (topic, place, env, facts) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const result = await runGuide(fixture, [topic], { env: { ...CLAUDE, ...env } });
    expect(result.code, result.stderr).toBe(0);
    const active: ActiveBlocks = {
      platform: "codingAgent",
      harness: "claude",
      autoHandover: true,
      ...facts,
    };
    const playbook = renderGuideTemplate("playbook/playbook.md", active, COMMAND_FORM);
    const guide = renderGuideTemplate(`playbook/${topic}.md`, active, COMMAND_FORM);
    expect(result.stdout).toBe(place === "alone" ? `${guide}\n` : `${playbook}\n\n${guide}\n`);
  });
});

describe("the awareness check without the setting", () => {
  // Nothing else reaches a non-interactive assistant during its run. A dispatcher gets its messages
  // from its supervisor.
  it.each<[string, string, string, NodeJS.ProcessEnv, SessionFacts, boolean]>([
    [
      "is asked of",
      "a non-interactive assistant",
      "working-session",
      NON_INTERACTIVE,
      { nonInteractive: true },
      true,
    ],
    ["is not asked of", "an interactive session", "working-session", {}, {}, false],
    [
      "is not asked of",
      "a dispatcher",
      "playbook",
      DISPATCHER,
      { nonInteractive: true, dispatcher: true },
      false,
    ],
  ])("%s %s", async (_verb, _name, topic, env, facts, awareness) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const result = await runGuide(fixture, [topic], { env: { ...CLAUDE, ...env } });
    expect(result.code, result.stderr).toBe(0);
    const playbookWith = (fact: boolean) =>
      renderGuideTemplate(
        "playbook/playbook.md",
        { platform: "codingAgent", harness: "claude", ...facts, awareness: fact },
        COMMAND_FORM,
      );
    expect(result.stdout.startsWith(`${playbookWith(awareness)}\n`)).toBe(true);
    expect(playbookWith(!awareness)).not.toBe(playbookWith(awareness));
  });
});

describe("the entry guide of a coding-agent session", () => {
  it.each([
    [["working-session"], "an interactive session", {}],
    [["working-session"], "a non-interactive assistant without the role", NON_INTERACTIVE],
    [["playbook", "dispatcher"], "a dispatcher session", DISPATCHER],
  ])("names %j alone, in that order, for %s", async (topics, _name, env) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const result = await runGuide(fixture, [], { env: { ...CLAUDE, ...env } });
    expect(result.code, result.stderr).toBe(0);
    expect(guideTopicsNamedIn(result.stdout)).toEqual(topics);
  });
});

describe("guide project boundaries", () => {
  it("prints the static project guide without project.root or a project report", async () => {
    const fixture = makeFixture();
    makeRepository(fixture.root, "discovered-project");
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    writeBrokenRegistry(fixture);
    const result = await runGuide(fixture, ["project"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("discovered-project");
    expect(result.stdout).not.toContain(realpathSync(fixture.root));
  });

  it("requires project.root under codingAgent for the project-lifecycle runbook only", async () => {
    const omitted = makeFixture();
    writeConfig(omitted.home, CODING_AGENT_CONFIG);
    const refused = await runGuide(omitted, ["project-lifecycle"]);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect((await runGuide(omitted, ["project-workspace-setup"])).code).toBe(0);

    const configured = makeFixture();
    writeConfig(configured.home, { ...CODING_AGENT_CONFIG, project: { root: "~/all-projects" } });
    const rendered = await runGuide(configured, ["project-lifecycle"]);
    expect(rendered.code, rendered.stderr).toBe(0);
    expect(rendered.stdout).toContain("~/all-projects");
  });

  it("renders playbook topics without a project report or discovered instructions", async () => {
    const fixture = makeFixture();
    writeConfig(fixture.home, { ...CODING_AGENT_CONFIG, project: { root: "~/projects" } });
    const main = makeRepository(fixture.root, "project", {
      assistantInstructionsFile: "handbook.md",
    });
    writeFileSync(join(main, "handbook.md"), "Main guide\n");
    const linked = join(fixture.root, "linked");
    addInitialCommit(main);
    addWorktree(main, linked, "feature");
    const nested = join(linked, "src", "nested");
    mkdirSync(nested, { recursive: true });
    writeBrokenRegistry(fixture);
    for (const cwd of [main, nested, fixture.root]) {
      for (const args of [[], ...PLAYBOOK_TOPICS.codingAgent.map((topic) => [topic])]) {
        const result = await runGuide(fixture, args, { cwd });
        expect(result.code, result.stderr).toBe(0);
        expect(result.stdout).not.toContain("Main guide");
      }
    }
  });

  it("propagates report failures for guide code", async () => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    writeBrokenRegistry(fixture);
    const result = await runGuide(fixture, ["code"], {
      cwd: makeRepository(fixture.root, "project"),
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("registry.json");
  });
});

describe("global assistant instructions", () => {
  it("prints the file verbatim in the entry guide", async () => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const content = "Prefer the `pi` profile.\n{{#oc}}\nRun {{CMD}} assistant guide first.";
    const path = writeGlobalInstructions(fixture, `${content}\n\n \n`);
    const result = await runGuide(fixture, [], { env: { CLAUDECODE: "1" } });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(path);
    expect(result.stdout).toContain(content);
    expect(result.stdout).not.toContain(`${content}\n\n`);
  });

  it.each([
    ["an absent", undefined],
    ["a whitespace-only", " \n\t\n"],
  ])("names the path with %s file", async (_, text) => {
    const fixture = makeFixture();
    const path = join(fixture.home, ".alignfirst", "ASSISTANTS.md");
    if (text !== undefined) writeGlobalInstructions(fixture, text);
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const codingAgent = await runGuide(fixture, [], { env: { CLAUDECODE: "1" } });
    expect(codingAgent.code, codingAgent.stderr).toBe(0);
    expect(codingAgent.stdout).toContain(path);
    expect(codingAgent.stdout).not.toContain("<assistant-instructions");
  });

  it.each([
    { name: "the profile's file", profileText: "Profile rules.\n", other: {}, printed: "profile" },
    { name: "ASSISTANTS.md over a blank file", profileText: " \n", other: {}, printed: "shared" },
    {
      name: "ASSISTANTS.md when two profiles describe the session",
      profileText: "Profile rules.\n",
      other: { home: { harness: "claude" } },
      printed: "shared",
    },
  ])("prints $name", async ({ profileText, other, printed }) => {
    const fixture = makeFixture();
    writeSettings(fixture.home, {
      code: { profiles: { work: { harness: "claude" }, ...other } },
    });
    writeGlobalInstructions(fixture, "Shared rules.\n");
    writeGlobalInstructions(fixture, profileText, "ASSISTANTS.work.md");
    const result = await runGuide(fixture, [], { env: { CLAUDECODE: "1" } });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.includes("Profile rules.")).toBe(printed === "profile");
    expect(result.stdout.includes("Shared rules.")).toBe(printed === "shared");
  });

  it("fails the entry guide when the file cannot be read", async () => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const path = join(fixture.home, ".alignfirst", "ASSISTANTS.md");
    mkdirSync(path);
    const result = await runGuide(fixture, [], { env: { CLAUDECODE: "1" } });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(path);
  });

  it.each([["working-session"], ["code"]])("leaves the file out of guide %s", async (topic) => {
    const fixture = makeFixture();
    writeConfig(fixture.home, CODING_AGENT_CONFIG);
    const path = writeGlobalInstructions(fixture, "Prefer the `pi` profile.\n");
    const result = await runGuide(fixture, [topic], { env: { CLAUDECODE: "1" } });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("Prefer the `pi` profile.");
    expect(result.stdout).not.toContain(path);
  });
});

describe("renderBlocks", () => {
  it("keeps the active platform's input and preserves non-block placeholders", () => {
    const text = [
      "Shared.",
      "{{#oc}}",
      "OpenClaw only.",
      "{{/oc}}",
      "{{#codingAgent}}",
      "Coding agent only.",
      "{{/codingAgent}}",
      "{{PLACEHOLDER}}",
    ].join("\n");
    expect(renderBlocks(text, { platform: "openclaw" }, "t.md")).toBe(
      "Shared.\nOpenClaw only.\n{{PLACEHOLDER}}",
    );
    expect(renderBlocks(text, { platform: "codingAgent" }, "t.md")).toBe(
      "Shared.\nCoding agent only.\n{{PLACEHOLDER}}",
    );
  });

  it("selects nested blocks by surface and derived context", () => {
    const text = [
      "{{#oc}}",
      "OpenClaw.",
      "{{#ocSlack}}",
      "Slack.",
      "{{/ocSlack}}",
      "{{#ocDiscord}}",
      "Discord.",
      "{{/ocDiscord}}",
      "{{#ocApp}}",
      "App.",
      "{{/ocApp}}",
      "{{#ocThread}}",
      "Thread.",
      "{{/ocThread}}",
      "{{/oc}}",
      "{{#conversation}}",
      "Conversation.",
      "{{/conversation}}",
      "{{#codingAgent}}",
      "{{#conversation}}",
      "Assistant.",
      "{{/conversation}}",
      "{{/codingAgent}}",
    ].join("\n");
    const render = (active: ActiveBlocks) => renderBlocks(text, active, "t.md").split("\n");
    expect(render({ platform: "openclaw", surface: "slack" })).toEqual([
      "OpenClaw.",
      "Slack.",
      "Thread.",
    ]);
    expect(render({ platform: "openclaw", surface: "discord" })).toEqual([
      "OpenClaw.",
      "Discord.",
      "Thread.",
    ]);
    expect(render({ platform: "openclaw", surface: "app" })).toEqual([
      "OpenClaw.",
      "App.",
      "Conversation.",
    ]);
    expect(render({ platform: "openclaw" })).toEqual(["OpenClaw."]);
    expect(render({ platform: "codingAgent" })).toEqual(["Conversation.", "Assistant."]);
  });

  describe("with a slot", () => {
    const text = ["{{#codingAgent}}", "Before.", "", "{{>launch}}", "{{/codingAgent}}"].join("\n");
    const optionalText = text.replace("{{>launch}}", "{{>launch?}}");
    const partials: Partial<Record<CodingAgentId, string>> = {
      grok: "Grok Build.\n",
      pi: "{{#interactive}}\nPi, interactive.\n{{/interactive}}\nPi.\n",
      claude: "Claude Code.\n",
    };
    const render = (template: string, harness?: CodingAgentId) =>
      renderBlocks(
        template,
        { platform: "codingAgent", harness, nonInteractive: true },
        "t.md",
        (id) => partials[id],
      );

    it("inserts the partial of the assistant's harness, with its blocks rendered", () => {
      expect(render(text, "pi")).toBe("Before.\n\nPi.");
    });

    it("inserts every partial in registry order when the harness is unrecognized", () => {
      expect(render(text)).toBe("Before.\n\nClaude Code.\n\nPi.\n\nGrok Build.");
    });

    it("rejects a harness without the partial of a required slot", () => {
      expect(() => render(text, "codex")).toThrow("harness/codex/launch.md");
    });

    it("drops the line of an optional slot when the harness has no partial", () => {
      expect(render(optionalText, "codex")).toBe("Before.\n");
      expect(render(optionalText, "claude")).toBe("Before.\n\nClaude Code.");
    });
  });

  it("keeps the awareness block when the setting asks for it, anywhere", () => {
    const text = [
      "{{#awareness}}",
      "Check.",
      "{{/awareness}}",
      "{{#codingAgent}}",
      "{{#awareness}}",
      "Nested check.",
      "{{/awareness}}",
      "{{/codingAgent}}",
    ].join("\n");
    const render = (active: ActiveBlocks) => renderBlocks(text, active, "t.md");
    expect(render({ platform: "codingAgent" })).toBe("");
    expect(render({ platform: "codingAgent", awareness: true })).toBe("Check.\nNested check.");
    expect(render({ platform: "openclaw", surface: "app", awareness: true })).toBe("Check.");
  });

  it("keeps the handover block for a session that may hand over, and autoHandover on its fact", () => {
    const text = [
      "{{#handover}}",
      "Handover.",
      "{{#autoHandover}}",
      "By itself.",
      "{{/autoHandover}}",
      "{{/handover}}",
    ].join("\n");
    const render = (active: ActiveBlocks) => renderBlocks(text, active, "t.md");
    const claude: ActiveBlocks = { platform: "codingAgent", harness: "claude" };
    expect(render(claude)).toBe("Handover.");
    expect(render({ ...claude, autoHandover: true })).toBe("Handover.\nBy itself.");
    expect(render({ platform: "codingAgent", autoHandover: true })).toBe("Handover.\nBy itself.");
    const refused: ActiveBlocks[] = [
      { platform: "codingAgent", harness: "codex" },
      { ...claude, nonInteractive: true },
      { platform: "openclaw", surface: "app" },
    ];
    for (const active of refused) expect(render({ ...active, autoHandover: true })).toBe("");
  });

  it("keeps exactly one of interactive and nonInteractive, anywhere", () => {
    const text = [
      "{{#interactive}}",
      "Interactive.",
      "{{/interactive}}",
      "{{#nonInteractive}}",
      "Non-interactive.",
      "{{/nonInteractive}}",
      "{{#codingAgent}}",
      "{{#conversation}}",
      "{{#nonInteractive}}",
      "Nested non-interactive.",
      "{{/nonInteractive}}",
      "{{/conversation}}",
      "{{/codingAgent}}",
    ].join("\n");
    const render = (active: ActiveBlocks) => renderBlocks(text, active, "t.md").split("\n");
    expect(render({ platform: "openclaw", surface: "app" })).toEqual(["Interactive."]);
    expect(render({ platform: "codingAgent", harness: "claude" })).toEqual(["Interactive."]);
    expect(render({ platform: "codingAgent", harness: "claude", nonInteractive: true })).toEqual([
      "Non-interactive.",
      "Nested non-interactive.",
    ]);
  });

  // A render without either line leaves an assistant without the rule on the comments of its ticket.
  it("keeps exactly one of dispatched and undispatched, anywhere", () => {
    const text = [
      "{{#dispatched}}",
      "Dispatched.",
      "{{/dispatched}}",
      "{{#codingAgent}}",
      "{{#conversation}}",
      "{{#dispatched}}",
      "Nested dispatched.",
      "{{/dispatched}}",
      "{{/conversation}}",
      "{{/codingAgent}}",
      "{{#undispatched}}",
      "Undispatched.",
      "{{/undispatched}}",
    ].join("\n");
    const render = (active: ActiveBlocks) => renderBlocks(text, active, "t.md").split("\n");
    const assistant = { platform: "codingAgent", harness: "claude", nonInteractive: true } as const;
    expect(render({ ...assistant, dispatched: true })).toEqual([
      "Dispatched.",
      "Nested dispatched.",
    ]);
    for (const active of [
      { platform: "openclaw", surface: "app" },
      { platform: "codingAgent", harness: "claude" },
      assistant,
      { ...assistant, dispatcher: true },
    ] as const) {
      expect(render(active)).toEqual(["Undispatched."]);
    }
  });

  it.each([
    ["an unknown block", "{{#teams}}\nx\n{{/teams}}"],
    [
      "a platform block inside a platform block",
      "{{#oc}}\n{{#codingAgent}}\nx\n{{/codingAgent}}\n{{/oc}}",
    ],
    [
      "a surface block inside codingAgent",
      "{{#codingAgent}}\n{{#ocSlack}}\nx\n{{/ocSlack}}\n{{/codingAgent}}",
    ],
    ["a slot outside a codingAgent block", "{{>code-launch}}"],
    ["an unclosed block", "a\n{{#oc}}\nx"],
    ["a stray closing marker", "{{#oc}}\nx\n{{/codingAgent}}"],
  ])("rejects %s", (_name, text) => {
    expect(() => renderBlocks(text, { platform: "openclaw" }, "playbook/t.md")).toThrow(Error);
  });
});

// A fact that held for an interactive session would silently drop its re-read of the ticket.
describe("sessionFactsOf", () => {
  const DISPATCHED = { ...NON_INTERACTIVE, ALIGNFIRST_DISPATCHED: "1" };

  it.each<[string, NodeJS.ProcessEnv, "codingAgent" | "openclaw", boolean]>([
    ["an assistant that a dispatcher started", DISPATCHED, "codingAgent", true],
    ["a session without an assistant ID", { ALIGNFIRST_DISPATCHED: "1" }, "codingAgent", false],
    ["a dispatcher", { ...DISPATCHED, ALIGNFIRST_DISPATCHER: "1" }, "codingAgent", false],
    ["an OpenClaw session", DISPATCHED, "openclaw", false],
  ])("tells whether %s is dispatched", (_name, env, platform, dispatched) => {
    expect(sessionFactsOf(env, platform).dispatched === true).toBe(dispatched);
  });
});

function runGuide(
  fixture: Fixture,
  args: string[],
  overrides: RunOverrides = {},
): Promise<RunResult> {
  return runAlignfirst(fixture, ["assistant", "guide", ...args], overrides);
}

function renderHandoverVariant(topic: string, autoHandover: boolean): string {
  return renderGuideTemplate(
    `playbook/${topic}.md`,
    { platform: "codingAgent", harness: "claude", autoHandover },
    COMMAND_FORM,
  );
}

// Each topic once, in the order of its first guide call.
function guideTopicsNamedIn(guide: string): (string | undefined)[] {
  const topics = [...guide.matchAll(GUIDE_CALL)].map(([, named]) => named);
  return [...new Set(topics)];
}

// A command that reads the project report fails on it.
function writeBrokenRegistry(fixture: Fixture): void {
  const dir = join(fixture.home, ".alignfirst", "companions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "registry.json"), "not json");
}

function writeGlobalInstructions(fixture: Fixture, text: string, file = "ASSISTANTS.md"): string {
  const path = join(fixture.home, ".alignfirst", file);
  mkdirSync(join(fixture.home, ".alignfirst"), { recursive: true });
  writeFileSync(path, text);
  return path;
}
