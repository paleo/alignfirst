import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../../src/cli.js";
import { describeNativeStorage } from "../../src/code/native-context.js";
import { resolveAssistantHarness } from "../../src/assistant/harness.js";
import {
  type ProfileSelection,
  resolveCodeConfig,
  resolveQuotaConfig,
} from "../../src/code/code-config.js";
import type { CodingProfile } from "../../src/code/code-settings.js";
import {
  type AssistantSettings,
  assistantSettingsOf,
  requireProjectRoot,
  settingsOf,
} from "../../src/settings.js";
import {
  launchCallerOf,
  layoutContextOf,
  makeSink,
  writeSettings as writeConfig,
} from "../helpers.js";

const homes: string[] = [];
// biome-ignore lint/suspicious/noTemplateCurlyInString: Exercises literal environment values.
const LITERAL_ENV = "$HOME/${KEY} `echo x`";
const PROFILES = {
  global: { harness: "claude" },
  project: { harness: "codex" },
  recorded: { harness: "pi" },
  explicit: { harness: "claude" },
  detected: { harness: "codex" },
} satisfies Record<string, CodingProfile>;

interface ReferenceCase {
  selection: ProfileSelection;
  profiles?: Record<string, object>;
  fallbackProfile?: string;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function makeHome(config?: object): string {
  const home = mkdtempSync(join(tmpdir(), "alignfirst-config-"));
  homes.push(home);
  if (config !== undefined) writeConfig(home, config);
  return home;
}

function load(home: string): AssistantSettings {
  return assistantSettingsOf({ ...layoutContextOf(home), form: "alignfirst" });
}

// The profile `test` of `profileConfig` is ignored with one warning, and selecting it fails.
function expectIgnoredProfile(home: string): void {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const settings = load(home);
  expect(settings.code.profiles).toEqual({});
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("code.profiles.test"));
  expect(warn.mock.calls[0]?.[0]).toContain(settings.path);
  expect(() => resolveCodeConfig(settings, launchCallerOf({}), { explicit: "test" })).toThrow(
    "code.profiles.test",
  );
  warn.mockRestore();
}

function profileConfig(profile: object): object {
  return { code: { fallbackProfile: "test", profiles: { test: profile } } };
}

function run(home: string, argv: string[], env: NodeJS.ProcessEnv = {}) {
  const stdout = makeSink();
  const stderr = makeSink();
  return main({
    argv: ["node", "alignfirst", ...argv],
    cwd: home,
    home,
    env: { HOME: home, ...env },
    stdout,
    stderr,
  }).then((code) => ({ code, stdout: stdout.text(), stderr: stderr.text() }));
}

describe("settings shape", () => {
  it("keeps absent settings and file settings distinct from effective defaults", () => {
    const home = makeHome();
    const config = load(home);
    expect(config).toEqual({
      path: join(home, ".alignfirst/settings.json"),
      code: {},
      ignored: [],
    });
    expect(resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" }))).toMatchObject({
      profile: null,
      harness: "claude",
      skipPermissions: false,
      unset: [],
      childEnv: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" },
    });
    expect(config.code).toEqual({});
  });

  it("resolves project.root against the home or the settings directory", () => {
    const home = makeHome({ project: { root: "~/projects" } });
    expect(load(home).projectRoot).toEqual({
      path: join(home, "projects"),
      written: "~/projects",
    });
    writeConfig(home, { project: { root: "../work" } });
    expect(requireProjectRoot(load(home)).path).toBe(join(home, "work"));
    expect(() => requireProjectRoot(load(makeHome()))).toThrow(Error);
  });

  it("reads no root projectsRoot, with a warning that points to project.root", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(load(makeHome({ projectsRoot: "~/projects" })).projectRoot).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("project.root"));
  });

  it("records malformed JSON as an invalid file, without the content, a warning or a rewrite", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const text = '{"secret":"private-json-value" trailing}';
    const home = makeHome({});
    const path = join(home, ".alignfirst/settings.json");
    writeFileSync(path, text);
    expect(load(home)).toEqual({
      path,
      code: {},
      ignored: [],
      invalidFile: `invalid settings file ${path}: must contain valid JSON`,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("accepts an exact cliVersion without a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = makeHome({ cliVersion: "1.2.3-rc.1" });
    expect(settingsOf({ ...layoutContextOf(home), form: "alignfirst" }).cliVersion).toBe(
      "1.2.3-rc.1",
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["^1.2.3", "01.2.3", "1.2.3-."])("ignores the cliVersion %s", (cliVersion) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = makeHome({ cliVersion });
    expect(settingsOf({ ...layoutContextOf(home), form: "alignfirst" }).cliVersion).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("cliVersion"));
  });

  it.each([
    [{ code: { agent: "old" } }],
    [{ portRange: { first: 28000, last: 28599 } }],
    [{ code: { profile: "x", profiles: { x: { harness: "pi" } } } }],
  ])("ignores a retired setting with a warning %j", (settings) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(load(makeHome(settings)).code).not.toHaveProperty("agent");
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reads a profile agent without harness as harness, with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacy = { agent: "claude", defaultModel: "opus" };
    const home = makeHome({ code: { profiles: { x: { harness: "pi" }, legacy } } });
    expect(load(home).code.profiles?.legacy).toEqual({
      harness: "claude",
      defaultModel: "opus",
    });
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    [profileConfig({}), "harness"],
    [profileConfig({ harness: "other" }), "harness"],
    [profileConfig({ harness: "pi", modelFamilies: { glm: "zai" } }), "unknown family"],
    [profileConfig({ harness: "pi", modelFamilies: { gpt: "openai/{latest}" } }), "family prefix"],
    [profileConfig({ harness: "codex", modelFamilies: { gpt: "openai" } }), "family outside pi"],
    [
      profileConfig({ harness: "pi", modelAliases: { x: "zai/glm-{latest}-{latest}" } }),
      "two placeholders",
    ],
    [profileConfig({ harness: "pi", models: ["zai/glm-{latest}-{latest}"] }), "two placeholders"],
    [profileConfig({ harness: "pi", defaultModel: "zai/{latest}-{latest}" }), "two placeholders"],
    [profileConfig({ harness: "claude", models: ["claude-opus-{latest}"] }), "claude placeholder"],
    [profileConfig({ harness: "pi", env: { "bad-name": "x" } }), "env"],
    [profileConfig({ harness: "pi", env: { X: "a\0b" } }), "NUL"],
    [profileConfig({ harness: "pi", env: { X: "x" }, unset: ["X"] }), "overlaps"],
    [
      profileConfig({ harness: "claude", configDir: "x", env: { CLAUDE_CONFIG_DIR: "y" } }),
      "conflicts",
    ],
    [profileConfig({ harness: "agy", configDir: "~/.gemini" }), "agy configDir"],
    [profileConfig({ harness: "claude", quota: { source: "agy", configDir: "x" } }), "agy quota"],
    [profileConfig({ harness: "pi", quota: { source: "pi" } }), "source"],
    [profileConfig({ harness: "pi", quota: { source: "none", unset: [] } }), "no other options"],
    [profileConfig({ harness: "pi", disabled: true, configDir: 1 }), "disabled shape"],
  ])("ignores a profile that breaks a domain rule %j (%s)", (settings) => {
    expectIgnoredProfile(makeHome(settings));
  });

  it("ignores a profile with a null directory conflict in env and unset", () => {
    const agent = "claude";
    const variable = "CLAUDE_CONFIG_DIR";
    for (const conflict of [{ env: { [variable]: "private" } }, { unset: [variable] }]) {
      const home = makeHome(profileConfig({ harness: agent, configDir: null, ...conflict }));
      expectIgnoredProfile(home);
      writeConfig(
        home,
        profileConfig({ harness: "pi", quota: { source: agent, configDir: null, ...conflict } }),
      );
      expectIgnoredProfile(home);
    }
  });

  it("ignores the retired defaultProfiles map", () => {
    const map = { claude: "a" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = makeHome({
      code: {
        defaultProfiles: map,
        profiles: { a: { harness: "claude" }, b: { harness: "claude" } },
      },
    });
    const config = load(home);
    expect(config.code).not.toHaveProperty("defaultProfiles");
    expect(() => resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" }))).toThrow(Error);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("warns at every fixed settings shape,discards unknown values and preserves maps and bytes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = makeHome({
      unknownRoot: "private-value",
      code: {
        unknownCode: { nested: "private-value" },
        profiles: {
          "sk-secret-profile\n\u001b[31m": {
            harness: "pi",
            unknownProfile: ["private-value"],
            env: { CUSTOM: "private-value" },
            modelAliases: { custom: "private-value" },
            quota: { source: "none", unknownQuota: "private-value" },
          },
        },
      },
    });
    const path = join(home, ".alignfirst/settings.json");
    const before = readFileSync(path);
    const config = load(home);
    const profile = config.code.profiles?.["sk-secret-profile\n\u001b[31m"];
    expect(profile).toEqual({
      harness: "pi",
      env: { CUSTOM: "private-value" },
      modelAliases: { custom: "private-value" },
      quota: { source: "none" },
    });
    expect(warn).toHaveBeenCalledTimes(4);
    const warnings = warn.mock.calls.flat().join("\n");
    for (const field of [
      "unknownRoot",
      "code.unknownCode",
      "code.profiles[<entry>].unknownProfile",
      "code.profiles[<entry>].quota.unknownQuota",
    ])
      expect(warnings).toContain(field);
    for (const text of ["private-value", "sk-secret-profile", "\u001b"])
      expect(warnings).not.toContain(text);
    expect(readFileSync(path)).toEqual(before);
  });

  it("escapes unusual unknown property names on one physical warning line", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    load(makeHome({ "bad\n\u001b\u0085\u202e\u{e0001}.key": "private-value" }));
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('settings["bad\\n\\u001b\\u0085\\u202e\\udb40\\udc01.key"]'),
    );
    for (const character of ["\n", "\u001b", "\u0085", "\u202e", "\u{e0001}"])
      expect(warn.mock.calls[0]?.[0]).not.toContain(character);
  });

  it("still ignores an invalid recognized value alongside stale properties", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const settings = load(
      makeHome({
        stale: true,
        code: {
          defaultProfiles: {},
          profiles: { broken: { harness: "pi", default: "yes", stale: true } },
        },
      }),
    );
    expect(settings.code.profiles).toEqual({});
    expect(() => resolveCodeConfig(settings, launchCallerOf({}), { explicit: "broken" })).toThrow(
      "code.profiles.broken",
    );
  });

  it("normalizes coding and quota directories but preserves literal values and typed quota", () => {
    const home = makeHome(
      profileConfig({
        harness: "pi",
        configDir: "~/pi dir",
        env: { LITERAL: LITERAL_ENV },
        quota: {
          source: "codex",
          configDir: "../quota",
          env: { ENDPOINT: "literal" },
          unset: ["TOKEN"],
        },
      }),
    );
    const config = load(home);
    const code = resolveCodeConfig(config, launchCallerOf({}));
    expect(code.configDir).toBe(join(home, "pi dir"));
    expect(code.childEnv.LITERAL).toBe(LITERAL_ENV);
    expect(code.quota).toEqual({
      source: "codex",
      configDir: join(home, "quota"),
      env: { ENDPOINT: "literal" },
      unset: ["TOKEN"],
    });
    expect(code.childEnv.ENDPOINT).toBeUndefined();
  });
});

describe("assistant's harness", () => {
  it.each([
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "pi", CLAUDECODE: "1" }, "pi"],
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "", CLAUDECODE: "1" }, "claude"],
    [{ ALIGNDEV_ASSISTANT_HARNESS: "pi", CLAUDECODE: "1" }, "pi"],
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "", ALIGNDEV_ASSISTANT_HARNESS: "codex" }, "codex"],
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "claude", ALIGNDEV_ASSISTANT_HARNESS: "pi" }, "claude"],
    [{ ANTIGRAVITY_AGENT: "1" }, "agy"],
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "grok" }, "grok"],
    [{ CLAUDECODE: "1", AI_AGENT: "pi" }, undefined],
    [{}, undefined],
  ])("resolves %j to %s", (env, harness) => {
    expect(resolveAssistantHarness(env).harness).toBe(harness);
  });

  it.each(["ALIGNFIRST_ASSISTANT_HARNESS", "ALIGNDEV_ASSISTANT_HARNESS"])(
    "names %s, the variable read, when its value is invalid",
    (variable) => {
      expect(() => resolveAssistantHarness({ [variable]: "codingAgent" })).toThrow(variable);
    },
  );

  it("rejects an invalid ALIGNFIRST_ASSISTANT_HARNESS even before a named selection", () => {
    const config = load(makeHome({ code: { profiles: PROFILES } }));
    const env = { ALIGNFIRST_ASSISTANT_HARNESS: "codingAgent" };
    expect(() => resolveCodeConfig(config, launchCallerOf(env), { explicit: "explicit" })).toThrow(
      Error,
    );
  });
});

describe("profile resolution", () => {
  it.each([
    [{ explicit: "explicit", project: { profile: "project" }, recorded: "recorded" }, "explicit"],
    [{ project: { profile: "project" }, recorded: "recorded" }, "project"],
    [{ recorded: "recorded" }, "recorded"],
    [{}, "global"],
  ])("uses exact precedence %j", (selection, expected) => {
    const config = load(makeHome({ code: { fallbackProfile: "global", profiles: PROFILES } }));
    for (const env of [{}, { CLAUDECODE: "1", AI_AGENT: "pi" }])
      expect(resolveCodeConfig(config, launchCallerOf(env), selection).profile).toBe(expected);
  });

  it.each([
    [undefined, "/elsewhere", true],
    [null, undefined, true],
    [null, "~/.claude", false],
    ["~/native", "~/other/../native", true],
    ["~/native", undefined, false],
    ["~/native", "~/other", false],
  ])("matches configDir %j against a session variable %j: %s", (configDir, variable, matches) => {
    const home = makeHome({ code: { profiles: { own: { harness: "claude", configDir } } } });
    const env = {
      CLAUDECODE: "1",
      ...(variable === undefined ? {} : { CLAUDE_CONFIG_DIR: variable.replace("~", home) }),
    };
    const code = resolveCodeConfig(load(home), launchCallerOf(env));
    expect(code.profile).toBe(matches ? "own" : null);
    expect(code.harness).toBe("claude");
  });

  it.each([
    ["~/elsewhere", "anywhere"],
    [undefined, "unset"],
    ["~/work", "work"],
  ])("prefers an exact configDir match over a default omitted one: %j", (variable, expected) => {
    const home = makeHome({
      code: {
        profiles: {
          anywhere: { harness: "claude", default: true },
          unset: { harness: "claude", configDir: null },
          work: { harness: "claude", configDir: "~/work" },
        },
      },
    });
    const env = {
      CLAUDECODE: "1",
      ...(variable === undefined ? {} : { CLAUDE_CONFIG_DIR: variable.replace("~", home) }),
    };
    expect(resolveCodeConfig(load(home), launchCallerOf(env)).profile).toBe(expected);
  });

  it.each([
    ["codex", "CODEX_HOME", { CODEX_THREAD_ID: "t" }],
    ["pi", "PI_CODING_AGENT_DIR", { AI_AGENT: "pi" }],
    ["grok", "GROK_HOME", { GROK_AGENT: "1" }],
  ] as const)("reads the %s session's own directory variable", (harness, variable, marker) => {
    const home = makeHome({ code: { profiles: { own: { harness, configDir: "~/native" } } } });
    const config = load(home);
    const env = { ...marker, [variable]: join(home, "native") };
    expect(resolveCodeConfig(config, launchCallerOf(env)).profile).toBe("own");
    expect(
      resolveCodeConfig(
        config,
        launchCallerOf({ ...marker, CLAUDE_CONFIG_DIR: join(home, "native") }),
      ).profile,
    ).toBeNull();
  });

  it("breaks a tie between candidates only with default: true, without leaking values", () => {
    const harness = "claude";
    const marker = { CLAUDECODE: "1" };
    for (const flag of [undefined, false]) {
      const config = load(
        makeHome({
          code: {
            profiles: {
              first: { harness, default: flag, env: { SECRET: "never-print-me" } },
              second: { harness, default: flag },
            },
          },
        }),
      );
      expect(() => resolveCodeConfig(config, launchCallerOf(marker))).toThrow(Error);
      expect(() => resolveCodeConfig(config, launchCallerOf(marker))).not.toThrow(/never-print-me/);
      expect(
        resolveCodeConfig(config, launchCallerOf(marker), { explicit: "second" }).profile,
      ).toBe("second");
    }
    const config = load(
      makeHome({
        code: { profiles: { first: { harness }, second: { harness, default: true } } },
      }),
    );
    expect(resolveCodeConfig(config, launchCallerOf(marker)).profile).toBe("second");
  });

  it("follows the assistant profile's defaultAgentProfile once", () => {
    const config = load(
      makeHome({
        code: {
          profiles: {
            assistant: { harness: "claude", defaultAgentProfile: "worker" },
            worker: { harness: "codex", defaultAgentProfile: "other" },
            other: { harness: "pi" },
          },
        },
      }),
    );
    expect(resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" }))).toMatchObject({
      profile: "worker",
      harness: "codex",
    });
  });

  it.each([
    [{ CLAUDECODE: "1" }, "claude"],
    [{ CODEX_THREAD_ID: "t" }, "codex"],
    [{ ALIGNFIRST_ASSISTANT_HARNESS: "pi" }, "pi"],
    [{ ANTIGRAVITY_AGENT: "1" }, "agy"],
  ])(
    "uses the built-ins of %j without an assistant's profile, ignoring the fallback",
    (env, harness) => {
      const config = load(
        makeHome({
          code: {
            fallbackProfile: "fallback",
            profiles: { fallback: { harness: harness === "claude" ? "codex" : "claude" } },
          },
        }),
      );
      expect(resolveCodeConfig(config, launchCallerOf(env))).toMatchObject({
        profile: null,
        harness,
      });
    },
  );

  it.each([{}, { CLAUDECODE: "1", AI_AGENT: "pi" }])(
    "requires code.fallbackProfile or --profile without a recognized assistant's profile %j",
    (env) => {
      const home = makeHome({ code: { profiles: {} } });
      expect(() => resolveCodeConfig(load(home), launchCallerOf(env))).toThrow(Error);
      writeConfig(home, { code: { profiles: { only: { harness: "pi" } } } });
      expect(() => resolveCodeConfig(load(home), launchCallerOf(env))).toThrow(/only/);
      writeConfig(home, {
        code: { profiles: { first: { harness: "pi" }, second: { harness: "claude" } } },
      });
      expect(() => resolveCodeConfig(load(home), launchCallerOf(env))).toThrow(/first.*second/);
    },
  );

  it.each<[string, (target: string) => ReferenceCase]>([
    ["--profile", (target) => ({ selection: { explicit: target } })],
    [
      "defaultAgentProfile",
      (target) => ({
        selection: { explicit: "ok" },
        profiles: { referrer: { harness: "pi", defaultAgentProfile: target } },
      }),
    ],
    ["fallbackProfile", (target) => ({ selection: { explicit: "ok" }, fallbackProfile: target })],
  ])("fails a %s reference to a missing or disabled profile", (_origin, build) => {
    for (const target of ["missing", "off"]) {
      const { selection, profiles, fallbackProfile } = build(target);
      const config = load(
        makeHome({
          code: {
            fallbackProfile,
            profiles: {
              ok: { harness: "claude" },
              off: { harness: "claude", disabled: true },
              ...profiles,
            },
          },
        }),
      );
      expect(() => resolveCodeConfig(config, launchCallerOf({}), selection)).toThrow(Error);
    }
  });

  it("checks neither references nor duplicates inside disabled profiles", () => {
    const config = load(
      makeHome({
        code: {
          profiles: {
            ok: { harness: "claude", default: true },
            off: { harness: "claude", default: true, disabled: true, defaultAgentProfile: "gone" },
          },
        },
      }),
    );
    expect(resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" })).profile).toBe("ok");
  });

  it("rejects duplicate defaults even with a named selection", () => {
    const selection = { explicit: "first" };
    const config = load(
      makeHome({
        code: {
          fallbackProfile: "first",
          profiles: {
            first: { harness: "pi", default: true },
            second: { harness: "pi", default: true },
          },
        },
      }),
    );
    expect(() => resolveCodeConfig(config, launchCallerOf({}), selection)).toThrow(Error);
  });

  it("keeps different model defaults for each detected agent", () => {
    const home = makeHome({
      code: {
        profiles: {
          claude: { harness: "claude", default: true, defaultModel: "opus" },
          codex: { harness: "codex", default: true, defaultModel: "sol" },
          pi: { harness: "pi", default: true, defaultModel: "openai/sol", models: ["openai/sol"] },
        },
      },
    });
    const config = load(home);
    expect(resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" })).defaultModel).toBe(
      "opus",
    );
    expect(
      resolveCodeConfig(config, launchCallerOf({ CODEX_THREAD_ID: "thread" })).defaultModel,
    ).toBe("sol");
    expect(resolveCodeConfig(config, launchCallerOf({ AI_AGENT: "pi" })).defaultModel).toBe(
      "openai/sol",
    );
  });

  it("resumes a historical null profile on the built-ins of a coding harness only", () => {
    const config = load(makeHome({ code: { fallbackProfile: "global", profiles: PROFILES } }));
    const historical = { recorded: null };
    expect(resolveCodeConfig(config, launchCallerOf({ AI_AGENT: "pi" }), historical)).toMatchObject(
      {
        profile: null,
        harness: "pi",
      },
    );
    for (const env of [{}, { CLAUDECODE: "1", AI_AGENT: "pi" }])
      expect(() => resolveCodeConfig(config, launchCallerOf(env), historical)).toThrow(Error);
    expect(
      resolveCodeConfig(config, launchCallerOf({}), { ...historical, explicit: "explicit" })
        .profile,
    ).toBe("explicit");
  });

  it("never falls through a named selection error", () => {
    const config = load(makeHome({ code: { fallbackProfile: "global", profiles: PROFILES } }));
    for (const selection of [
      { explicit: "missing" },
      { project: { profile: "missing" } },
      { recorded: "missing" },
      { explicit: " " },
    ]) {
      expect(() =>
        resolveCodeConfig(config, launchCallerOf({ CLAUDECODE: "1" }), selection),
      ).toThrow(Error);
    }
    expect(
      resolveCodeConfig(config, launchCallerOf({}), { explicit: "explicit", recorded: "deleted" })
        .profile,
    ).toBe("explicit");
  });

  it("uses own properties for arbitrary profile and alias names", () => {
    const home = makeHome(
      JSON.parse(
        '{"code":{"fallbackProfile":"__proto__","profiles":{"__proto__":{"harness":"pi","modelAliases":{"constructor":"provider/model-a"}}}}}',
      ),
    );
    expect(resolveCodeConfig(load(home), launchCallerOf({})).profile).toBe("__proto__");
    writeConfig(home, { code: { fallbackProfile: "constructor", profiles: {} } });
    expect(() => resolveCodeConfig(load(home), launchCallerOf({}))).toThrow(Error);
  });

  it("validates defaults with the same accepted-name policy, without alias recursion", () => {
    const home = makeHome(
      profileConfig({ harness: "codex", defaultModel: "fast", modelAliases: { fast: "model-a" } }),
    );
    expect(resolveCodeConfig(load(home), launchCallerOf({})).defaultModel).toBe("fast");
    writeConfig(
      home,
      profileConfig({
        harness: "codex",
        defaultModel: "model-a",
        models: ["fast"],
        modelAliases: { fast: "model-a" },
      }),
    );
    expect(() => resolveCodeConfig(load(home), launchCallerOf({}))).toThrow(Error);
  });

  it("accepts a Pi defaultModel only among the names the profile declares", () => {
    const home = makeHome(profileConfig({ harness: "pi", defaultModel: "sol", models: [] }));
    expect(() => resolveCodeConfig(load(home), launchCallerOf({}))).toThrow(Error);
    writeConfig(
      home,
      profileConfig({ harness: "pi", defaultModel: "sol", modelFamilies: { gpt: "openai" } }),
    );
    expect(resolveCodeConfig(load(home), launchCallerOf({}))).toMatchObject({
      defaultModel: "sol",
      modelFamilies: { gpt: "openai" },
    });
  });

  it.each([
    [{}, false],
    [{ models: ["native-model-high"] }, true],
    [{ modelAliases: { high: "native-model-high" } }, false],
    [{ modelAliases: { "native-model-high": "gemini-{latest}-neon" } }, true],
  ])("accepts an Antigravity defaultModel only among its accepted names %j", (extra, accepted) => {
    const home = makeHome(
      profileConfig({ harness: "agy", defaultModel: "native-model-high", ...extra }),
    );
    const resolve = () => resolveCodeConfig(load(home), launchCallerOf({}));
    if (accepted) expect(resolve().defaultModel).toBe("native-model-high");
    else expect(resolve).toThrow(Error);
  });

  it("ignores a profile whose defaultEffort is outside the harness's built-in levels", () => {
    expectIgnoredProfile(makeHome(profileConfig({ harness: "claude", defaultEffort: "minimal" })));
  });

  it("checks defaultEffort against the profile's own efforts when nonempty", () => {
    const home = makeHome(
      profileConfig({ harness: "claude", defaultEffort: "deep", efforts: ["quick", "deep"] }),
    );
    expect(load(home).code.profiles?.test).toMatchObject({
      defaultEffort: "deep",
    });
    writeConfig(
      home,
      profileConfig({ harness: "claude", defaultEffort: "high", efforts: ["deep"] }),
    );
    expectIgnoredProfile(home);
  });

  it.each([
    ["claude", "CLAUDE_CONFIG_DIR", ".claude"],
    ["codex", "CODEX_HOME", ".codex"],
    ["pi", "PI_CODING_AGENT_DIR", ".pi/agent"],
    ["grok", "GROK_HOME", ".grok"],
  ] as const)(
    "preserves omitted/null/string %s directory semantics immutably",
    (agent, variable, directory) => {
      const home = makeHome();
      const caller = Object.freeze({
        HOME: home,
        PATH: "/fixture/bin",
        ANTHROPIC_API_KEY: "private-key",
        CLAUDE_CONFIG_DIR: "inherited-claude",
        CODEX_HOME: "inherited-codex",
        PI_CODING_AGENT_DIR: "inherited-pi",
        GROK_HOME: "inherited-grok",
        TOKEN: "private-token",
        CLAUDE_CODE_SESSION_ID: "parent",
      });
      for (const configDir of [undefined, null, `~/${directory}`]) {
        writeConfig(
          home,
          profileConfig({ harness: agent, configDir, unset: ["TOKEN"], env: { KEEP: "yes" } }),
        );
        const path = join(home, ".alignfirst/settings.json");
        const bytes = readFileSync(path);
        const config = load(home);
        const stored = config.code.profiles?.test;
        if (stored?.harness === "openclaw") throw new Error("expected a coding-agent profile");
        Object.freeze(stored?.unset);
        Object.freeze(stored?.env);
        Object.freeze(stored);
        const before = JSON.stringify(config);
        const code = resolveCodeConfig(config, launchCallerOf(caller));
        const resolved = typeof configDir === "string" ? join(home, directory) : configDir;
        expect(code.configDir).toBe(resolved);
        expect(code.childEnv[variable]).toBe(
          resolved === null ? undefined : (resolved ?? caller[variable]),
        );
        if (configDir === null) expect(Object.hasOwn(code.childEnv, variable)).toBe(false);
        const description = describeNativeStorage(code);
        if (typeof resolved === "string") expect(description).toContain(resolved);
        expect(description).not.toContain(caller[variable]);
        expect(description).not.toContain("private-key");
        for (const other of [
          "CLAUDE_CONFIG_DIR",
          "CODEX_HOME",
          "PI_CODING_AGENT_DIR",
          "GROK_HOME",
        ] as const) {
          if (other !== variable) expect(code.childEnv[other]).toBe(caller[other]);
        }
        expect(code.childEnv).toMatchObject({
          HOME: home,
          PATH: caller.PATH,
          ANTHROPIC_API_KEY: caller.ANTHROPIC_API_KEY,
          KEEP: "yes",
        });
        expect(code.childEnv.TOKEN).toBeUndefined();
        expect(code.childEnv.CLAUDE_CODE_SESSION_ID).toBeUndefined();
        expect(code.unset).toEqual(["TOKEN"]);
        expect(caller[variable]).toBe(`inherited-${agent}`);
        expect(JSON.stringify(config)).toBe(before);
        expect(readFileSync(path)).toEqual(bytes);
      }
    },
  );

  it("finalizes the child environment once without mutating caller or merging profiles", () => {
    const home = makeHome({
      code: {
        profile: "global",
        profiles: {
          global: { harness: "codex", env: { OTHER: "no" }, skipPermissions: true },
          selected: {
            harness: "claude",
            configDir: "../native",
            unset: ["TOKEN"],
            env: {
              KEEP: "profile",
              CLAUDE_CODE_SESSION_ID: "forbidden",
              CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "5",
            },
          },
        },
      },
    });
    const env = Object.freeze({
      TOKEN: "secret",
      KEEP: "caller",
      HOME: home,
      PI_MODEL: "parent",
      PATH: "/fixture/bin",
    });
    const config = load(home);
    const before = JSON.stringify(config);
    const code = resolveCodeConfig(config, launchCallerOf(env), { explicit: "selected" });
    expect(code.childEnv).toEqual({
      KEEP: "profile",
      HOME: home,
      PATH: "/fixture/bin",
      CLAUDE_CONFIG_DIR: join(home, "native"),
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
      ALIGNFIRST_DELEGATED_AGENT: "1",
    });
    expect(env.TOKEN).toBe("secret");
    expect(JSON.stringify(config)).toBe(before);
    expect(code.skipPermissions).toBe(false);
  });

  it.each([
    ["lists it in unset", { unset: ["ALIGNFIRST_DELEGATED_AGENT"] }],
    ["sets it in env", { env: { ALIGNFIRST_DELEGATED_AGENT: "0" } }],
  ])("marks the coding agent as delegated when the profile %s", (_name, settings) => {
    const home = makeHome(profileConfig({ harness: "codex", ...settings }));
    const code = resolveCodeConfig(load(home), launchCallerOf({}));
    expect(code.childEnv.ALIGNFIRST_DELEGATED_AGENT).toBe("1");
  });
});

// The session would work on the state of another AlignFirst home.
describe("ALIGNFIRST_HOME of the child environment", () => {
  it.each([
    { origin: "the variable", fromVariable: true, profile: { unset: ["ALIGNFIRST_HOME"] } },
    { origin: "the variable", fromVariable: true, profile: { env: { ALIGNFIRST_HOME: "/other" } } },
    { origin: "the default", fromVariable: false, profile: { env: { ALIGNFIRST_HOME: "/other" } } },
    { origin: "the default", fromVariable: false, profile: {} },
  ])("follows a launcher on $origin over the profile $profile", ({ fromVariable, profile }) => {
    const home = makeHome(profileConfig({ harness: "claude", ...profile }));
    const caller = {
      env: { ALIGNFIRST_HOME: "/inherited" },
      alignfirstHome: { path: "/launcher", fromVariable },
    };
    const { childEnv } = resolveCodeConfig(load(home), caller, { explicit: "test" });
    expect(childEnv.ALIGNFIRST_HOME).toBe(fromVariable ? "/launcher" : undefined);
  });
});

// A leaked role variable turns an agent into an assistant, or an assistant into a dispatcher.
describe("role variables of the child environment", () => {
  const ROLE_VARIABLES = {
    ALIGNFIRST_DELEGATED_AGENT: "1",
    ALIGNFIRST_AGENT_ID: "caller",
    ALIGNFIRST_ASSISTANT_ID: "caller",
    ALIGNFIRST_DISPATCHER: "1",
    ALIGNFIRST_DISPATCHED: "1",
  };

  function roleVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(env).filter(([name]) => name in ROLE_VARIABLES));
  }

  it.each([
    ["on a ticket", { dispatcher: false, dispatched: false }, {}],
    ["a dispatcher", { dispatcher: true, dispatched: false }, { ALIGNFIRST_DISPATCHER: "1" }],
    ["dispatched", { dispatcher: false, dispatched: true }, { ALIGNFIRST_DISPATCHED: "1" }],
  ])(
    "gives an assistant its identity, and only the role that its launch carries (%s)",
    (_label, role, variables) => {
      const expected = { ALIGNFIRST_ASSISTANT_ID: "1a2b3c4d", ...variables };
      const home = makeHome(profileConfig({ harness: "claude", env: ROLE_VARIABLES }));
      const code = resolveCodeConfig(load(home), launchCallerOf(ROLE_VARIABLES), {
        explicit: "test",
        assistant: { id: "1a2b3c4d", ...role },
      });
      expect(roleVariables(code.childEnv)).toEqual(expected);
    },
  );

  it.each([
    [undefined, { ALIGNFIRST_DELEGATED_AGENT: "1" }],
    ["1a2b3c4d", { ALIGNFIRST_DELEGATED_AGENT: "1", ALIGNFIRST_AGENT_ID: "1a2b3c4d" }],
  ])(
    "gives an agent the ID of its launch alone (%s), whatever the caller and the profile set",
    (agentId, expected) => {
      const home = makeHome(profileConfig({ harness: "claude", env: ROLE_VARIABLES }));
      const code = resolveCodeConfig(load(home), launchCallerOf(ROLE_VARIABLES), {
        explicit: "test",
        agentId,
      });
      expect(roleVariables(code.childEnv)).toEqual(expected);
    },
  );
});

describe("assistant profile", () => {
  const ASSISTANT = { id: "1a2b3c4d", dispatcher: false, dispatched: false };

  // Following the delegation would start the assistant under the agent's account.
  it("takes the caller's own profile without following its defaultAgentProfile", () => {
    const home = makeHome({
      code: {
        profiles: {
          own: { harness: "claude", defaultAgentProfile: "worker" },
          worker: { harness: "claude", configDir: "~/worker" },
        },
      },
    });
    const env = { CLAUDECODE: "1" };
    expect(
      resolveCodeConfig(load(home), launchCallerOf(env), { assistant: ASSISTANT }).profile,
    ).toBe("own");
    expect(resolveCodeConfig(load(home), launchCallerOf(env)).profile).toBe("worker");
  });

  it("accepts a named Grok Build profile for an assistant", () => {
    const home = makeHome(profileConfig({ harness: "grok", defaultEffort: "none" }));
    expect(
      resolveCodeConfig(load(home), launchCallerOf({}), { explicit: "test", assistant: ASSISTANT }),
    ).toMatchObject({
      profile: "test",
      harness: "grok",
      defaultEffort: "none",
      childEnv: { ALIGNFIRST_ASSISTANT_ID: ASSISTANT.id },
    });
  });

  it("refuses a codex profile", () => {
    const home = makeHome(profileConfig({ harness: "codex" }));
    expect(resolveCodeConfig(load(home), launchCallerOf({}), { explicit: "test" }).harness).toBe(
      "codex",
    );
    expect(() =>
      resolveCodeConfig(load(home), launchCallerOf({}), { explicit: "test", assistant: ASSISTANT }),
    ).toThrow();
  });
});

describe("Grok Build quota configuration", () => {
  it.each([
    [undefined, "coding-store"],
    [{ source: "grok", configDir: "~/quota-store" }, "quota-store"],
  ])("uses the intended native store with quota %j", (quota, quotaStore) => {
    const home = makeHome(profileConfig({ harness: "grok", configDir: "~/coding-store", quota }));
    const caller = { GROK_HOME: join(home, "caller-store") };
    const code = resolveCodeConfig(load(home), launchCallerOf(caller), { explicit: "test" });

    expect(code.childEnv.GROK_HOME).toBe(join(home, "coding-store"));
    expect(resolveQuotaConfig(code, caller)).toMatchObject({
      source: "grok",
      env: { GROK_HOME: join(home, quotaStore) },
    });
  });
});

describe("command boundaries outside Git", () => {
  it("shares the assistant's profile across commands", async () => {
    const home = makeHome({
      code: {
        profiles: {
          inferred: {
            harness: "claude",
            default: true,
            configDir: "~/native",
            defaultModel: "opus",
          },
          other: { harness: "claude" },
        },
      },
    });
    for (const args of [
      ["code", "--help"],
      ["assistant", "guide", "code"],
    ]) {
      const env = { CLAUDECODE: "1", CLAUDE_CONFIG_DIR: join(home, "native") };
      const result = await run(home, args, env);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain("inferred");
      expect(result.stdout).toContain("claude");
    }
    expect(existsSync(join(home, ".plans"))).toBe(false);
    expect(existsSync(join(home, ".git"))).toBe(false);
  });

  it.each([
    ["code", "--help"],
    ["assistant", "guide", "code"],
  ])("resolves --profile without detection or .plans %j", async (...args) => {
    const home = makeHome({ code: { profiles: PROFILES } });
    const result = await run(home, [...args, "--profile", "recorded"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("recorded");
    expect(result.stdout).toContain("pi");
    expect(existsSync(join(home, ".plans"))).toBe(false);
    expect(existsSync(join(home, ".alignfirst/companions"))).toBe(false);
    expect(() => requireProjectRoot(load(home))).toThrow();
  });

  it("rejects --profile on unrelated commands", async () => {
    const args = ["code", "status", "--help"];
    const home = makeHome({
      code: { fallbackProfile: "x", profiles: { x: { harness: "pi" } } },
    });
    const env = {};
    const baseline = await run(home, args, env);
    expect(baseline.code, baseline.stderr).toBe(0);
    const result = await run(home, [...args, "--profile", "x"], env);
    expect(result.code).toBe(1);
  });

  it("resolves the assistant's harness only for guide and profile-selecting code commands", async () => {
    const home = makeHome({ code: { fallbackProfile: "x", profiles: { x: { harness: "pi" } } } });
    const env = { ALIGNFIRST_ASSISTANT_HARNESS: "unknown" };
    for (const args of [
      ["--help"],
      ["--version"],
      ["code", "status", "--help"],
      ["project", "--help"],
    ])
      expect((await run(home, args, env)).code).toBe(0);
    for (const args of [
      ["code", "--help"],
      ["code", "quota"],
      ["assistant", "guide"],
      ["assistant", "guide", "code"],
    ])
      expect((await run(home, args, env)).code).toBe(1);
  });
});
