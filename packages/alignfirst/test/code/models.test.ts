import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readModelList, writeModelList } from "../../src/code/model-lists.js";
import {
  createExecutableModelResolver,
  createModelLists,
} from "../../src/code/model-resolution.js";
import { expandBuiltInAlias, expandModelAlias, resolveModels } from "../../src/code/models.js";
import {
  CatalogDiagnosticError,
  type CatalogOutput,
  type ModelCatalogRunner,
  type ModelDiscoveryContext,
  ModelSignInRequiredError,
} from "../../src/harness/model-catalog.js";
import type { CatalogAgentId } from "../../src/harness/registry.js";
import { storePath } from "../../src/store/database.js";
import { createMemory, type Memory } from "../../src/store/memory.js";
import { alignfirstHomeOf } from "../helpers.js";

const CONTEXT = { cwd: "/project", env: { PATH: "/bin" } };
const CODEX_PATTERN = "gpt-{latest}-sol";
const PI_PATTERN = "openai/gpt-{latest}-sol";
const AGY_PATTERN = "gemini-{latest}-neon";
const GROK_PATTERN = "grok-{latest}";
const PI_MODELS = piResponse([
  ["openai", "gpt-2-sol"],
  ["openai", "gpt-2.1-sol"],
  ["openai", "gpt-2.2-sol"],
  ["openai", "gpt-2.2-sol-variant"],
  ["openai", "gpt-2.10-sol-variant"],
  ["anthropic", "claude-opus-2-1"],
  ["anthropic", "claude-opus-1-2-20250101"],
  ["anthropic", "claude-opus-3-20300101"],
  ["zai", "glm-1.4"],
  ["zai", "glm-2.1-flash"],
]);
const AGY_MODELS = [
  "gemini-2-neon-high\tGemini 2 Neon (High)",
  "gemini-2-neon-low\tGemini 2 Neon (Low)",
  "gemini-3-neon-lite-high\tGemini 3 Neon Lite (High)",
  "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
  "gemini-1.8-hydrogen-medium\tGemini 1.8 Hydrogen (Medium)",
  "gemini-1.8-hydrogen-low\tGemini 1.8 Hydrogen (Low)",
  "",
].join("\n");

const GROK_MODELS = [
  "You are logged in with cursor.com.",
  "- grok-99.1",
  "",
  "Default model: grok-4.7",
  "",
  "Available models:",
  "  * grok-4.7 (default)",
  "  - grok-4.10",
  "  - composer-2.5",
  "",
].join("\n");

// Answers the first `get_available_models` request with one model.
const ANSWER_CATALOG_REQUEST = `let input = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  input += chunk;
  if (!input.includes("\\n")) return;
  const { id, type } = JSON.parse(input.slice(0, input.indexOf("\\n")));
  if (type !== "get_available_models") process.exit(3);
  const models = [{ provider: "openai", id: "gpt-2.2-sol" }];
  process.stdout.write(JSON.stringify({ id, type: "response", success: true, data: { models } }) + "\\n");
});`;

describe("resolveModels", () => {
  it.each([
    [
      { harness: "claude", modelAliases: { fast: "sonnet" } },
      ["fable", "opus", "sonnet", "haiku", "fast"],
    ],
    [
      { harness: "codex", models: [], modelAliases: { sol: "x" } },
      ["astra", "sol", "terra", "luna"],
    ],
    [
      { harness: "agy", modelAliases: { fast: "gemini-2-neon" } },
      ["carbon", "neon", "hydrogen", "fast"],
    ],
    [{ harness: "grok" }, ["grok"]],
    [{ harness: "pi" }, []],
    [
      { harness: "pi", modelFamilies: { gemini: "google" } },
      ["carbon", "neon", "hydrogen", "flash"],
    ],
    [
      {
        harness: "pi",
        modelFamilies: { claude: "anthropic", gpt: "openai" },
        modelAliases: { glm: "zai/glm-{latest}" },
      },
      ["fable", "opus", "sonnet", "haiku", "astra", "sol", "terra", "luna", "glm"],
    ],
    [{ harness: "pi", models: ["zai/glm-1.4"], modelFamilies: { gpt: "openai" } }, ["zai/glm-1.4"]],
  ] as const)("accepts for %j the names %j", (profile, expected) => {
    expect(resolveModels(profile)).toEqual(expected);
  });
});

describe("expandBuiltInAlias", () => {
  it.each([
    [{ harness: "claude" }, "opus", "opus"],
    [{ harness: "codex" }, "sol", "gpt-{latest}-sol"],
    [{ harness: "agy" }, "hydrogen", "gemini-{latest}-hydrogen"],
    [{ harness: "agy" }, "flash", "flash"],
    [{ harness: "grok" }, "grok", GROK_PATTERN],
    [
      { harness: "pi", modelFamilies: { gemini: "google" } },
      "flash",
      "google/gemini-{latest}-flash",
    ],
    [{ harness: "pi", modelFamilies: { gpt: "openai" } }, "luna", "openai/gpt-{latest}-luna"],
    [
      { harness: "pi", modelFamilies: { claude: "anthropic" } },
      "opus",
      "anthropic/claude-opus-{latest}",
    ],
    [{ harness: "pi", modelFamilies: { gpt: "openai" } }, "opus", "opus"],
  ] as const)("maps %j and %s to %s", (profile, model, selector) => {
    expect(expandBuiltInAlias(profile, model)).toBe(selector);
  });
});

describe("expandModelAlias", () => {
  it("expands exactly once and uses own alias properties", () => {
    const aliases = { fast: "sol", sol: "do-not-recurse" };
    expect(expandModelAlias("fast", aliases)).toBe("sol");
    expect(expandModelAlias("constructor", aliases)).toBe("constructor");
    expect(expandModelAlias(undefined, aliases)).toBeUndefined();
  });
});

describe("pattern resolution", () => {
  it.each([
    ["openai/gpt-{latest}-sol", "openai/gpt-2.2-sol"],
    ["anthropic/claude-opus-{latest}", "anthropic/claude-opus-2-1"],
    ["zai/glm-{latest}", "zai/glm-1.4"],
  ])("resolves %s to the newest whole-string match, %s", async (pattern, selector) => {
    const resolve = createExecutableModelResolver({ pi: async () => completed(PI_MODELS) });
    await expect(resolve("pi", pattern, CONTEXT)).resolves.toBe(selector);
  });

  it("rejects a Pi pattern without its provider", async () => {
    const resolve = createExecutableModelResolver({ pi: async () => completed(PI_MODELS) });
    await expect(resolve("pi", "gpt-{latest}-sol", CONTEXT)).rejects.toThrow(Error);
  });

  it("orders major and minor versions numerically", async () => {
    const slugs = [
      "gpt-1.9-astra",
      "gpt-2-astra",
      "gpt-1.9-terra",
      "gpt-1.10-terra",
      "gpt-2.1-luna",
      "gpt-99.1-sol",
    ];
    const resolve = createExecutableModelResolver({ codex: async () => codexCatalog(slugs) });
    await expect(resolve("codex", "gpt-{latest}-astra", CONTEXT)).resolves.toBe("gpt-2-astra");
    await expect(resolve("codex", "gpt-{latest}-terra", CONTEXT)).resolves.toBe("gpt-1.10-terra");
    await expect(resolve("codex", "gpt-{latest}-luna", CONTEXT)).resolves.toBe("gpt-2.1-luna");
  });

  it("rejects two models that share the newest version", async () => {
    const resolve = createExecutableModelResolver({
      codex: async () => codexCatalog(["m-6.1", "m-6.2", "m-6-2"]),
    });
    await expect(resolve("codex", "m-{latest}", CONTEXT)).rejects.toThrow(Error);
  });

  it("resolves the efforts of an Antigravity model to its base name, ignoring variants", async () => {
    const resolve = createExecutableModelResolver({ agy: async () => completed(AGY_MODELS) });
    await expect(resolve("agy", AGY_PATTERN, CONTEXT)).resolves.toBe("gemini-2-neon");
    await expect(resolve("agy", "gemini-{latest}-hydrogen-low", CONTEXT)).resolves.toBe(
      "gemini-1.8-hydrogen",
    );
  });

  it("skips discovery for an omitted model, a selector without {latest}, and Claude", async () => {
    const runner = vi.fn(async () => codexCatalog([]));
    const resolve = createExecutableModelResolver({ codex: runner, pi: runner, agy: runner });
    await expect(resolve("codex", undefined, CONTEXT)).resolves.toBeUndefined();
    await expect(resolve("codex", "sol", CONTEXT)).resolves.toBe("sol");
    await expect(resolve("pi", " provider/model:high ", CONTEXT)).resolves.toBe(
      " provider/model:high ",
    );
    await expect(resolve("claude", "claude-opus-{latest}", CONTEXT)).resolves.toBe(
      "claude-opus-{latest}",
    );
    expect(runner).not.toHaveBeenCalled();
  });

  it("reuses one successfully parsed catalog for several patterns", async () => {
    const runner = vi.fn(async () => codexCatalog(["gpt-2.1-terra", "gpt-1.7-luna"]));
    const resolve = createExecutableModelResolver({ codex: runner });
    await expect(resolve("codex", "gpt-{latest}-terra", CONTEXT)).resolves.toBe("gpt-2.1-terra");
    await expect(resolve("codex", "gpt-{latest}-luna", CONTEXT)).resolves.toBe("gpt-1.7-luna");
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("never reuses catalogs from a different effective execution context", async () => {
    const runner = vi.fn(async (context: ModelDiscoveryContext) =>
      codexCatalog([context.env.CODEX_HOME === "a" ? "gpt-1-sol" : "gpt-9-sol"]),
    );
    const resolver = createExecutableModelResolver({ codex: runner });
    expect(
      await resolver("codex", CODEX_PATTERN, {
        cwd: "/a",
        env: { CODEX_HOME: "a", PATH: "/a/bin" },
      }),
    ).toBe("gpt-1-sol");
    expect(
      await resolver("codex", CODEX_PATTERN, {
        cwd: "/b",
        env: { CODEX_HOME: "b", PATH: "/b/bin" },
      }),
    ).toBe("gpt-9-sol");
    expect(runner).toHaveBeenCalledTimes(2);
  });
});

describe("remembered model lists", () => {
  // SQLite writes the time of a row: each stored row is set to NOON, a time of the same local day
  // as NOON and of a previous local day for NEXT_DAY, in every time zone.
  const NOON = new Date("2026-11-28T12:00:00Z");
  const NEXT_DAY = new Date("2026-11-29T12:00:00Z");
  const VERSION = "codex-cli 0.172.0";
  let home: string;
  let memory: Memory;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "alignfirst-model-lists-"));
    memory = createMemory(alignfirstHomeOf(home));
  });

  afterEach(() => {
    memory.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("resolves from a fresh list without any catalog command", async () => {
    await seed("codex", ["gpt-1-sol"]);
    const runner = vi.fn(async () => codexCatalog(["gpt-2-sol"]));
    expect(await resolver({ codex: runner })("codex", CODEX_PATTERN, CONTEXT)).toBe("gpt-1-sol");
    expect(runner).not.toHaveBeenCalled();
  });

  it.each<[string, { now?: Date; version?: string; context?: ModelDiscoveryContext }]>([
    ["a previous day", { now: NEXT_DAY }],
    ["another CLI version", { version: "codex-cli 0.173.0" }],
    ["another native directory", { context: { cwd: "/project", env: { CODEX_HOME: "/b" } } }],
  ])("looks the list up again on %s and stores it", async (_case, options) => {
    await seed("codex", ["gpt-1-sol"]);
    const context: ModelDiscoveryContext = options.context ?? CONTEXT;
    const runner = vi.fn(async () => codexCatalog(["gpt-2-sol"]));
    expect(await resolver({ codex: runner }, options)("codex", CODEX_PATTERN, context)).toBe(
      "gpt-2-sol",
    );
    expect(runner).toHaveBeenCalledTimes(1);
    expect(await readModelList(memory, "codex", context)).toMatchObject({
      cliVersion: options.version ?? VERSION,
      configDir: context.env.CODEX_HOME ?? null,
      models: ["gpt-2-sol"],
    });
  });

  it("resolves from the stored list of the same directory when the catalog fails", async () => {
    await seed("codex", ["gpt-1-sol"]);
    const before = await readModelList(memory, "codex", CONTEXT);
    const runner = async () => ({ exitCode: 1, stdout: "", stderr: "" });
    expect(
      await resolver({ codex: runner }, { now: NEXT_DAY })("codex", CODEX_PATTERN, CONTEXT),
    ).toBe("gpt-1-sol");
    expect(await readModelList(memory, "codex", CONTEXT)).toEqual(before);
  });

  it("never serves another directory's list when the catalog fails", async () => {
    await seed("pi", ["openai/gpt-1-sol"]);
    const context = { cwd: "/project", env: { PI_CODING_AGENT_DIR: "/pi-b" } };
    const runner = async () => ({ exitCode: 1, stdout: "", stderr: "" });
    await expect(resolver({ pi: runner })("pi", PI_PATTERN, context)).rejects.toThrow(Error);
  });

  it("reports a catalog sign-in when the stored list of the directory holds no match", async () => {
    await seed("pi", ["openai/gpt-1-terra"]);
    const resolve = resolver({ pi: async () => completed(piResponse([])) }, { now: NEXT_DAY });
    await expect(resolve("pi", PI_PATTERN, CONTEXT)).rejects.toBeInstanceOf(
      ModelSignInRequiredError,
    );
  });

  it("keeps a Pi list per project directory that holds .pi, and one for the others", async () => {
    const [projectA, projectB, plainA, plainB] = ["a", "b", "c", "d"].map((name) => {
      const directory = join(home, name);
      mkdirSync(directory);
      return directory;
    });
    for (const project of [projectA, projectB]) mkdirSync(join(project, ".pi"));
    const listed = (cwd: string) => ({ ...CONTEXT, cwd, profile: "pi-work" });
    const resolveWith = async (cwd: string, id: string) =>
      resolver({ pi: async () => completed(piResponse([["openai", id]])) })(
        "pi",
        PI_PATTERN,
        listed(cwd),
      );
    expect(await resolveWith(projectA, "gpt-1-sol")).toBe("openai/gpt-1-sol");
    expect(await resolveWith(projectB, "gpt-2-sol")).toBe("openai/gpt-2-sol");
    expect(await resolveWith(plainA, "gpt-3-sol")).toBe("openai/gpt-3-sol");
    await setAllUpdatedAt("2026-11-28 12:00:00");
    expect(await resolveWith(plainB, "gpt-4-sol")).toBe("openai/gpt-3-sol");
    expect((await readModelList(memory, "pi", listed(projectA)))?.models).toEqual([
      "openai/gpt-1-sol",
    ]);
  });

  it("tells apart a relative native directory under two working directories", async () => {
    const env = { PI_CODING_AGENT_DIR: "pi-agent" };
    const runner = vi.fn(async () => completed(piResponse([["openai", "gpt-1-sol"]])));
    for (const cwd of ["/a", "/b"]) {
      await resolver({ pi: runner })("pi", PI_PATTERN, { cwd, env });
    }
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("looks a fresh list without a match up again once", async () => {
    await seed("codex", ["gpt-1-terra"]);
    const runner = vi.fn(async () => codexCatalog(["gpt-1-terra", "gpt-1-sol"]));
    expect(await resolver({ codex: runner })("codex", CODEX_PATTERN, CONTEXT)).toBe("gpt-1-sol");
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("runs the catalog at each resolution and no version command without a memory", async () => {
    const file = join(home, "file");
    writeFileSync(file, "");
    const unavailable = createMemory(alignfirstHomeOf(file));
    const readVersion = vi.fn(async () => VERSION);
    const runner = vi.fn(async () => codexCatalog(["gpt-1-sol"]));
    for (let i = 0; i < 2; ++i) {
      const resolve = createExecutableModelResolver(
        { codex: runner },
        { memory: unavailable, readVersion },
      );
      expect(await resolve("codex", CODEX_PATTERN, CONTEXT)).toBe("gpt-1-sol");
    }
    expect(runner).toHaveBeenCalledTimes(2);
    expect(readVersion).not.toHaveBeenCalled();
  });

  it("keeps one row per profile of a harness, and one for the built-in profile", async () => {
    const owners = [CONTEXT, { ...CONTEXT, profile: "a" }];
    for (const [index, owner] of owners.entries()) {
      const runner = async () => codexCatalog([`gpt-${index}-sol`]);
      await resolver({ codex: runner })("codex", CODEX_PATTERN, owner);
    }
    for (const [index, owner] of owners.entries()) {
      expect((await readModelList(memory, "codex", owner))?.models).toEqual([`gpt-${index}-sol`]);
    }
  });

  it("stores Antigravity ids with their effort and resolves them without it", async () => {
    await resolver({ agy: async () => completed(AGY_MODELS) })("agy", AGY_PATTERN, CONTEXT);
    expect((await readModelList(memory, "agy", CONTEXT))?.models).toContain("gemini-2-neon-high");
    await setAllUpdatedAt("2026-11-28 12:00:00");
    const runner = vi.fn(async () => completed(""));
    expect(await resolver({ agy: runner })("agy", AGY_PATTERN, CONTEXT)).toBe("gemini-2-neon");
    expect(runner).not.toHaveBeenCalled();
  });

  it("discovers Grok Build's marked IDs under the selected native store and remembers them", async () => {
    const context = { cwd: home, env: { PATH: home, GROK_HOME: "native" } };
    writeFileSync(
      join(home, "grok"),
      `#!/bin/sh
[ "$#" -eq 1 ] && [ "$1" = models ] && [ "$GROK_HOME" = native ] || exit 3
printf '%s' '${GROK_MODELS}'
`,
      { mode: 0o755 },
    );
    const resolve = resolver({});
    await expect(resolve("grok", GROK_PATTERN, context)).resolves.toBe("grok-4.10");
    expect(await readModelList(memory, "grok", context)).toMatchObject({
      configDir: join(home, "native"),
      models: ["grok-4.7", "grok-4.10", "composer-2.5"],
    });
  });

  it.each([
    "  - grok-5.1\n",
    "Available models:\n\n",
    `${GROK_MODELS}  - grok-5.1 unrecognized annotation\n`,
  ])(
    "preserves the remembered Grok Build list when refresh gets malformed rows: %#",
    async (stdout) => {
      await seed("grok", ["grok-4.7"]);
      const catalogs = createModelLists(
        memory,
        { grok: async () => completed(stdout) },
        async () => VERSION,
      );
      const before = await catalogs.read("grok", CONTEXT);
      expect(before?.models).toEqual(["grok-4.7"]);
      await expect(catalogs.refresh("grok", CONTEXT)).rejects.toThrow(Error);
      expect(await catalogs.read("grok", CONTEXT)).toEqual(before);
    },
  );

  function resolver(
    runners: Partial<Record<CatalogAgentId, ModelCatalogRunner>>,
    { version = VERSION, now = NOON } = {},
  ) {
    return createExecutableModelResolver(runners, {
      memory,
      readVersion: async () => version,
      now: () => now,
    });
  }

  async function seed(harness: CatalogAgentId, models: readonly string[]): Promise<void> {
    await writeModelList(memory, harness, CONTEXT, {
      cliVersion: VERSION,
      configDir: null,
      models,
    });
    await setAllUpdatedAt("2026-11-28 12:00:00");
  }

  async function setAllUpdatedAt(updatedAt: string): Promise<void> {
    const database = new DatabaseSync(storePath(alignfirstHomeOf(home)));
    database.prepare("UPDATE store SET updated_at = ?").run(updatedAt);
    database.close();
  }
});

describe("catalog failures", () => {
  it.each([
    ["process failure", async () => Promise.reject(new Error("ENOENT"))],
    ["nonzero exit", async () => ({ exitCode: 1, stdout: "", stderr: "" })],
    ["malformed JSON", async () => completed("{")],
    ["malformed model", async () => completed(JSON.stringify({ models: [{}] }))],
    ["no matching model", async () => codexCatalog(["gpt-1.6-luna"])],
  ])("rejects %s", async (_name, runner) => {
    const resolve = createExecutableModelResolver({ codex: runner });
    const attempt = resolve("codex", CODEX_PATTERN, CONTEXT);
    await expect(attempt).rejects.toThrow(Error);
  });

  it("omits arbitrary injected runner failures", async () => {
    const resolver = createExecutableModelResolver({
      codex: async () => {
        throw new Error("injected-catalog-secret");
      },
    });
    const attempt = resolver("codex", CODEX_PATTERN, CONTEXT);
    await expect(attempt).rejects.toThrow(Error);
    await expect(attempt).rejects.not.toThrow("injected-catalog-secret");
  });

  it.each([0, 1])("reports Grok Build sign-out even with exit code %s", async (exitCode) => {
    const resolve = createExecutableModelResolver({
      grok: async () => ({ exitCode, stdout: "You are not authenticated.\n", stderr: "" }),
    });
    await expect(resolve("grok", GROK_PATTERN, CONTEXT)).rejects.toBeInstanceOf(
      ModelSignInRequiredError,
    );
  });

  it("sanitizes native catalog output and failure", async () => {
    const root = mkdtempSync(join(tmpdir(), "alignfirst-catalog-"));
    try {
      writeFileSync(
        join(root, "codex"),
        "#!/bin/sh\nprintf native-catalog-secret\nprintf native-catalog-secret >&2\nexit 1\n",
        { mode: 0o755 },
      );
      const resolver = createExecutableModelResolver();
      const context = { cwd: root, env: { HOME: root, CODEX_HOME: root, PATH: root } };
      const attempt = resolver("codex", CODEX_PATTERN, context);
      await expect(attempt).rejects.toThrow(Error);
      await expect(attempt).rejects.not.toThrow("native-catalog-secret");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sanitizes native spawn failures", async () => {
    const root = mkdtempSync(join(tmpdir(), "alignfirst-missing-catalog-"));
    try {
      await expect(
        createExecutableModelResolver()("codex", CODEX_PATTERN, {
          cwd: root,
          env: { HOME: root, CODEX_HOME: root, PATH: root },
        }),
      ).rejects.toThrow(Error);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Pi and Antigravity catalogs", () => {
  it.each([
    ["pi", PI_PATTERN, PI_MODELS.replaceAll("alignfirst-models", "other-request")],
    ["pi", PI_PATTERN, PI_MODELS.replace('"success":true', '"success":false')],
    ["pi", PI_PATTERN, PI_MODELS.trimEnd()],
    ["agy", AGY_PATTERN, "gemini-2-neon-high Gemini 2 Neon (High)\n"],
  ] as const)("rejects malformed %s catalog output", async (agent, pattern, output) => {
    const resolve = createExecutableModelResolver({ [agent]: async () => completed(output) });
    await expect(resolve(agent, pattern, CONTEXT)).rejects.toThrow(Error);
  });

  it("keeps a failed Pi command out of the sign-in handoff", async () => {
    const resolve = createExecutableModelResolver({
      pi: async () => ({ exitCode: 7, stdout: piResponse([]), stderr: "" }),
    });
    const attempt = resolve("pi", PI_PATTERN, CONTEXT);
    await expect(attempt).rejects.toThrow(Error);
    await expect(attempt).rejects.not.toBeInstanceOf(ModelSignInRequiredError);
  });

  it.each([
    ["pi", PI_PATTERN, completed(piResponse([]))],
    [
      "agy",
      AGY_PATTERN,
      {
        exitCode: 1,
        stdout: "",
        stderr: "Fetching available models...\nError: Please sign in to view available models.\n",
      },
    ],
  ] as const)("reports a %s catalog that requires sign-in", async (agent, pattern, output) => {
    const resolve = createExecutableModelResolver({ [agent]: async () => output });
    await expect(resolve(agent, pattern, CONTEXT)).rejects.toThrow(ModelSignInRequiredError);
  });

  it("reads Pi's catalog over RPC and closes its input", async () => {
    await withFakePi(
      `process.stderr.write("[extension] provider  model  ready\\n");
${ANSWER_CATALOG_REQUEST}
process.stdin.on("end", () => process.exit(0));
`,
      async (resolve) => {
        await expect(resolve()).resolves.toBe("openai/gpt-2.2-sol");
      },
    );
  });

  it("counts Pi's output limit in bytes", async () => {
    await withFakePi(
      `process.stderr.write("é".repeat(4_500_000), () => {
${ANSWER_CATALOG_REQUEST.replace('[{ provider: "openai", id: "gpt-2.2-sol" }]', "[]")}
process.stdin.on("end", () => process.exit(0));
});
`,
      async (resolve) => {
        await expect(resolve()).rejects.not.toBeInstanceOf(ModelSignInRequiredError);
      },
    );
  });

  // Fake timers end the deadline and the kill grace at once; the process and its signals stay real.
  it("kills a Pi process that ignores SIGTERM before reporting the failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await withFakePi(
        `process.on("SIGTERM", () => {});
require("node:fs").writeFileSync(require("node:path").join(__dirname, "pid"), String(process.pid));
setInterval(() => {}, 1000);
`,
        async (resolve, root) => {
          const attempt = resolve().then(
            () => undefined,
            (error: unknown) => error,
          );
          const pid = await vi.waitFor(() => {
            const text = readFileSync(join(root, "pid"), "utf8");
            expect(text).not.toBe("");
            return Number(text);
          });
          vi.runAllTimers();
          expect(await attempt).toBeInstanceOf(Error);
          expect(isRunning(pid)).toBe(false);
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails at once when a Pi extension opens a startup dialog", async () => {
    await withFakePi(
      `const request = { type: "extension_ui_request", id: "d", method: "confirm", title: "Trust?" };
process.stdout.write(JSON.stringify(request) + "\\n");
setInterval(() => {}, 1000);
`,
      async (resolve) => {
        await expect(resolve()).rejects.toBeInstanceOf(CatalogDiagnosticError);
      },
    );
  });

  it.each([
    [
      "a startup dialog that expires",
      `process.stdout.write(JSON.stringify({ ...DIALOG_REQUEST, timeout: 100 }) + "\\n");
${ANSWER_CATALOG_REQUEST}
process.stdin.on("end", () => process.exit(0));
`,
    ],
    [
      "a dialog after the response",
      `${ANSWER_CATALOG_REQUEST}
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify(DIALOG_REQUEST) + "\\n", () => process.exit(0));
});
`,
    ],
  ])("resolves a Pi catalog despite %s", async (_name, script) => {
    await withFakePi(
      `const DIALOG_REQUEST = { type: "extension_ui_request", id: "d", method: "confirm", title: "T" };
${script}`,
      async (resolve) => {
        await expect(resolve()).resolves.toBe("openai/gpt-2.2-sol");
      },
    );
  });

  it("closes the output pipes that a descendant holds after the command exits", async () => {
    const root = mkdtempSync(join(tmpdir(), "alignfirst-catalog-pipe-"));
    try {
      const result = join(root, "result");
      // The helper inherits stderr and writes past the output limit once the command has exited.
      const helper = `const waitForParent = () => {
  try {
    process.kill(Number(process.argv[1]), 0);
    setTimeout(waitForParent, 10);
  } catch {
    process.stderr.on("error", () => {});
    process.stderr.write("x".repeat(9_000_000), (error) => {
      require("node:fs").writeFileSync(${JSON.stringify(result)}, error ? "closed" : "open");
    });
  }
};
waitForParent();`;
      writeFileSync(
        join(root, "codex"),
        `#!${process.execPath}
const args = ["-e", ${JSON.stringify(helper)}, String(process.pid)];
const stdio = ["ignore", "ignore", "inherit"];
require("node:child_process").spawn(process.execPath, args, { stdio }).unref();
`,
        { mode: 0o755 },
      );
      const context = { cwd: root, env: { HOME: root, CODEX_HOME: root, PATH: root } };
      const attempt = createExecutableModelResolver()("codex", CODEX_PATTERN, context);
      await expect(attempt).rejects.toThrow(Error);
      await vi.waitFor(() => expect(readFileSync(result, "utf8")).toBe("closed"), {
        timeout: 5_000,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function completed(stdout: string): CatalogOutput {
  return { exitCode: 0, stdout, stderr: "" };
}

function codexCatalog(slugs: readonly string[]): CatalogOutput {
  return completed(JSON.stringify({ models: slugs.map((slug) => ({ slug })) }));
}

// Pi's RPC stdout: an unrelated protocol record, then the response to the catalog request.
function piResponse(models: readonly (readonly [string, string])[]): string {
  const response = {
    id: "alignfirst-models",
    type: "response",
    command: "get_available_models",
    success: true,
    data: { models: models.map(([provider, id]) => ({ provider, id, name: id })) },
  };
  return `${JSON.stringify({ type: "extension_ui_request", id: "x" })}\n${JSON.stringify(response)}\n`;
}

// Runs `test` with a resolver whose PATH holds only a `pi` executable running `script`.
async function withFakePi(
  script: string,
  test: (resolve: () => Promise<string | undefined>, root: string) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "alignfirst-pi-catalog-"));
  try {
    writeFileSync(join(root, "pi"), `#!${process.execPath}\n${script}`, { mode: 0o755 });
    const resolver = createExecutableModelResolver();
    const context = { cwd: root, env: { HOME: root, PATH: root } };
    await test(() => resolver("pi", PI_PATTERN, context), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
