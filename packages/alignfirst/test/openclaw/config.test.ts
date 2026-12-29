import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveAssistantHarness } from "../../src/assistant/harness.js";
import { main } from "../../src/cli.js";
import { resolveCodeConfig } from "../../src/code/code-config.js";
import { type AssistantSettings, assistantSettingsOf } from "../../src/settings.js";
import { launchCallerOf, layoutContextOf, makeSink, writeSettings } from "../helpers.js";

const OPENCLAW = { OPENCLAW_SHELL: "exec" };
const homes: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function makeHome(config?: object): string {
  const home = mkdtempSync(join(tmpdir(), "alignfirst-openclaw-config-"));
  homes.push(home);
  if (config !== undefined) writeSettings(home, config);
  return home;
}

function loadSettings(home: string): AssistantSettings {
  return assistantSettingsOf({ ...layoutContextOf(home), form: "alignfirst" });
}

describe("OpenClaw settings", () => {
  it("ignores the retired platform setting with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    loadSettings(makeHome({ platform: "openclaw" }));
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reads a legacy profile agent openclaw as its harness", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacy = { agent: "openclaw", defaultAgentProfile: "x" };
    const home = makeHome({ code: { profiles: { x: { harness: "pi" }, legacy } } });
    expect(loadSettings(home).code.profiles?.legacy).toEqual({
      harness: "openclaw",
      defaultAgentProfile: "x",
    });
  });

  it("accepts an openclaw profile with its own keys and warns on unknown ones", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const openclaw = { harness: "openclaw", defaultAgentProfile: "work", disabled: false };
    const home = makeHome({
      code: { profiles: { assistant: { ...openclaw, stale: 1 }, work: { harness: "pi" } } },
    });
    expect(loadSettings(home).code.profiles?.assistant).toEqual(openclaw);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    {},
    { default: true },
    { configDir: null },
    { models: [] },
    { modelFamilies: { gpt: "openai" } },
    { defaultEffort: "high" },
    { env: {} },
    { quota: { source: "none" } },
  ])(
    "ignores an openclaw profile without defaultAgentProfile or with coding-agent keys %j",
    (extra) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const defaultAgentProfile =
        Object.keys(extra).length === 0 ? {} : { defaultAgentProfile: "x" };
      const home = makeHome({
        code: {
          profiles: { assistant: { harness: "openclaw", ...defaultAgentProfile, ...extra } },
        },
      });
      expect(loadSettings(home).code.profiles).toEqual({});
    },
  );
});

describe("OpenClaw assistant's harness", () => {
  it.each([
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "pi", CLAUDECODE: "1", ...OPENCLAW }, "pi"],
    [{ ANTIGRAVITY_AGENT: "1", ...OPENCLAW }, "agy"],
    [{ GROK_AGENT: "1", ...OPENCLAW }, "grok"],
    [{ GROK_AGENT: "custom-agent", ...OPENCLAW }, "openclaw"],
    [{ GROK_SESSION_ID: "id", CURSOR_AGENT: "1", ...OPENCLAW }, "openclaw"],
    [OPENCLAW, "openclaw"],
    [{ CLAUDECODE: "1", AI_AGENT: "pi", ...OPENCLAW }, undefined],
    [{ OPENCLAW_SHELL: "other" }, undefined],
  ])("resolves %j to %s", (env, harness) => {
    expect(resolveAssistantHarness(env).harness).toBe(harness);
  });
});

describe("OpenClaw profile resolution", () => {
  it("delegates an openclaw session to its openclaw profile, else to the fallback", () => {
    const home = makeHome({
      code: {
        fallbackProfile: "fallback",
        profiles: {
          assistant: { harness: "openclaw", defaultAgentProfile: "service" },
          service: { harness: "pi" },
          fallback: { harness: "claude" },
        },
      },
    });
    expect(resolveCodeConfig(loadSettings(home), launchCallerOf(OPENCLAW)).profile).toBe("service");
    const config = loadSettings(home);
    const disabled = config.code.profiles?.assistant;
    if (disabled === undefined) throw new Error("missing fixture profile");
    disabled.disabled = true;
    expect(resolveCodeConfig(config, launchCallerOf(OPENCLAW)).profile).toBe("fallback");
  });

  it("requires code.fallbackProfile or --profile without an openclaw profile", () => {
    const home = makeHome({ code: { profiles: { only: { harness: "pi" } } } });
    expect(() => resolveCodeConfig(loadSettings(home), launchCallerOf(OPENCLAW))).toThrow(Error);
  });

  it("fails a reference to an openclaw profile", () => {
    const config = loadSettings(
      makeHome({
        code: {
          profiles: {
            ok: { harness: "claude" },
            assistant: { harness: "openclaw", defaultAgentProfile: "ok" },
          },
        },
      }),
    );
    expect(() => resolveCodeConfig(config, launchCallerOf({}), { explicit: "assistant" })).toThrow(
      Error,
    );
  });

  it("rejects two enabled openclaw profiles even with a named selection", () => {
    const profiles = {
      ok: { harness: "claude" },
      first: { harness: "openclaw", defaultAgentProfile: "ok" },
      second: { harness: "openclaw", defaultAgentProfile: "gone", disabled: true },
    };
    const home = makeHome({ code: { profiles } });
    expect(
      resolveCodeConfig(loadSettings(home), launchCallerOf({}), { explicit: "ok" }).profile,
    ).toBe("ok");
    writeSettings(home, {
      code: {
        profiles: { ...profiles, second: { harness: "openclaw", defaultAgentProfile: "ok" } },
      },
    });
    expect(() =>
      resolveCodeConfig(loadSettings(home), launchCallerOf({}), { explicit: "ok" }),
    ).toThrow(Error);
  });

  it("rejects --profile on the project guide", async () => {
    const home = makeHome({
      project: { root: "~/projects" },
      code: { fallbackProfile: "x", profiles: { x: { harness: "pi" } } },
    });
    mkdirSync(join(home, "projects"));
    const run = (args: string[]) =>
      main({
        argv: ["node", "alignfirst", ...args],
        cwd: home,
        home,
        env: { HOME: home, ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" },
        stdout: makeSink(),
        stderr: makeSink(),
      });
    expect(await run(["assistant", "guide", "project"])).toBe(0);
    expect(await run(["assistant", "guide", "project", "--profile", "x"])).toBe(1);
  });
});
