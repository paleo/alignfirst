import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

import { main as runMain } from "../../src/cli.js";
import { parseCodeArgs, type SessionArgs, validateSessionArgs } from "../../src/code/code-args.js";
import type { CodeOverrides } from "../../src/code/code-context.js";
import { buildRunConfig, type RunInput, resolveTicket } from "../../src/code/launch.js";
import { checkLaunchGuards } from "../../src/code/launch-guards.js";
import { resolveEfforts } from "../../src/code/efforts.js";
import type { MainOptions } from "../../src/context.js";
import { readMachineId } from "../../src/code/machine-id.js";
import { readModelList, writeModelList } from "../../src/code/model-lists.js";
import { createModelLists, type ExecutableModelResolver } from "../../src/code/model-resolution.js";
import { resolveModels } from "../../src/code/models.js";
import {
  appendTranscript,
  applyCompletion,
  RESULT_MARKER,
  type SessionFrontmatter,
  type SessionRecord,
  listSessionRecords,
  readCompletion,
  writeInitialSessionFile,
} from "../../src/code/session-file.js";
import type { CodeConfig } from "../../src/code/code-config.js";
import type { QuotaReader } from "../../src/code/quota.js";
import type { RunConfig } from "../../src/harness/agent-adapter.js";
import {
  type ModelCatalogRunner,
  ModelSignInRequiredError,
} from "../../src/harness/model-catalog.js";
import type { QuotaReport } from "../../src/harness/quota-reader.js";
import type { CodingAgentId } from "../../src/harness/registry.js";
import { listActivity } from "../../src/activity.js";
import { storePath } from "../../src/store/database.js";
import { createMemory, type Memory } from "../../src/store/memory.js";
import {
  alignfirstHomeOf,
  makeSink,
  writeConfig,
  writeRegistry,
  writeSettings,
} from "../helpers.js";
import {
  addInitialCommit,
  addWorktree,
  execGit,
  makeFixture,
  makeRepository,
  useProjectFixtures,
} from "../project/fixtures.js";
import {
  buildReport,
  type FakeAgent,
  installFakeAgent,
  installFakePi,
  printJsonLines,
  quote,
} from "./stand-ins.js";

// The default `claude` reply: a result for the resumed session, else for `session-1`.
const CLAUDE_RESULT = `id=session-1
previous=
for arg in "$@"; do
  if [ "$previous" = --resume ]; then id=$arg; fi
  previous=$arg
done
printf '{"type":"result","result":"done","session_id":"%s"}' "$id"`;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

useProjectFixtures();

type CodeRunOptions = MainOptions & CodeOverrides & { home: string };

// Runs the CLI in `cwd` (default: home).
function main(options: CodeRunOptions): Promise<number> {
  const { modelResolver, modelLists, quotaReader, ...rest } = options;
  return runMain({
    ...rest,
    cwd: options.cwd ?? options.home,
    env: { HOME: options.home, ...options.env },
    codeOverrides: { modelResolver, modelLists, quotaReader },
  });
}

// Makes `project` a Git main worktree whose `_sessions` sessions live in `companion`.
function registerSessionCompanion(home: string, project: string, companion: string): void {
  if (!existsSync(join(project, ".git"))) execGit(project, "init", "--quiet");
  writeRegistry(home, {
    projects: {
      [project]: { dir: companion, items: { ".plans": "project", _sessions: "companion" } },
    },
  });
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "alignfirst-code-"));
  tempDirs.push(dir);
  return dir;
}

function parse(tokens: string[]): SessionArgs {
  const command = parseCodeArgs(tokens, "alignfirst");
  if (command.kind !== "session")
    throw new Error(`expected a session command, got ${command.kind}`);
  return command.args;
}

function makeHome(config?: object): string {
  const home = makeTempDir();
  if (config !== undefined) writeConfig(home, config);
  return home;
}

function installFakeClaude(base: string, body = CLAUDE_RESULT): FakeAgent {
  return installFakeAgent(base, "claude", body);
}

describe("coding-agent selection", () => {
  it("requires a configured or detected agent before help", async () => {
    const home = makeHome();
    expect(
      await main({
        argv: ["node", "alignfirst", "code", "--help"],
        env: {},
        home,
        stderr: makeSink(),
      }),
    ).toBe(1);
  });

  it("prints the help of the models command without an agent", async () => {
    const home = makeHome();
    expect(
      await main({
        argv: ["node", "alignfirst", "code", "models", "--help"],
        env: {},
        home,
        stdout: makeSink(),
      }),
    ).toBe(0);
  });

  it("allows help without model discovery", async () => {
    const modelResolver = async () => {
      throw new Error("help must not discover models");
    };
    expect(
      await main({
        argv: ["node", "alignfirst", "code", "--help"],
        env: {},
        home: makeHome({ code: { harness: "codex" } }),
        stdout: makeSink(),
        modelResolver,
      }),
    ).toBe(0);
  });
});

describe("parseCodeArgs", () => {
  it.each<[string[], object]>([
    [["--help"], { kind: "help" }],
    [["-h"], { kind: "help" }],
    [["quota"], { kind: "quota", refresh: false }],
    [["quota", "--profile", "p", "--refresh"], { kind: "quota", profile: "p", refresh: true }],
    [["models"], { kind: "models", refresh: false }],
    [["models", "--profile", "p", "--refresh"], { kind: "models", profile: "p", refresh: true }],
    [
      ["status", ".plans/1/_sessions/run.md"],
      {
        kind: "status",
        target: { kind: "file", sessionFile: ".plans/1/_sessions/run.md" },
        includeResult: false,
      },
    ],
    [
      ["status", "--result", "--ticket", "AB-1"],
      { kind: "status", target: { kind: "ticket", ticket: "AB-1" }, includeResult: true },
    ],
    [["status", "--no-ticket"], { kind: "status", target: { kind: "noTicket" } }],
    [["status", "--meta", "k"], { kind: "status", target: { kind: "meta", meta: "k" } }],
    [
      ["new", "--protocol", "aad", "--ticket", "29", "--message", "go"],
      {
        kind: "session",
        args: { protocol: "aad", ticket: "29", noTicket: false, message: "go" },
      },
    ],
    [
      ["resume", "abc", "--protocol", "plan", "--quiet"],
      { kind: "session", args: { resume: "abc", protocol: "plan", quiet: true } },
    ],
    [
      ["new", "--no-ticket", "--protocol", "aad", "-m", "go", "--meta", "thread:room/abc.def"],
      { kind: "session", args: { noTicket: true, meta: "thread:room/abc.def" } },
    ],
  ])("maps %j", (tokens, expected) => {
    expect(parseCodeArgs(tokens, "alignfirst")).toMatchObject(expected);
  });

  it.each([
    [[]],
    [["spec"]],
    [["--new"]],
    [["new", "--nope"]],
    [["new", "extra", "-m", "go"]],
    [["new", "-m", "go", "--result"]],
    [["resume", "--message", "go"]],
    [["resume", "a", "b", "--message", "go"]],
    [["resume", "abc", "--no-ticket"]],
    [["status"]],
    [["status", "--result"]],
    [["status", "a.md", "b.md"]],
    [["status", "x.md", "--ticket", "1"]],
    [["status", "--ticket", "1", "--no-ticket"]],
    [["status", "--no-ticket", "--meta", "k"]],
    [["status", "--ticket", "../other"]],
    [["status", "run.md", "--quiet"]],
    [["status", "--message", "go"]],
    [["quota", "extra"]],
    [["models", "codex"]],
  ])("rejects %j", (tokens) => {
    expect(() => parseCodeArgs(tokens, "alignfirst")).toThrow(Error);
  });
});

describe("validateSessionArgs", () => {
  const CUSTOM = ["sonnet", "haiku"];

  function validate(
    tokens: string[],
    agent: CodingAgentId = "claude",
    models: readonly string[] = resolveModels({ harness: agent }),
  ): string | undefined {
    return validateSessionArgs(parse(tokens), models, resolveEfforts(agent, undefined));
  }

  it.each<[string[], CodingAgentId?, string[]?]>([
    [["new", "--protocol", "bogus", "--ticket", "1", "-m", "go"]],
    [["new", "--protocol", "catchup", "--ticket", "29"]],
    [["new", "-m", "go", "--model", "not-listed"]],
    [["new", "-m", "go", "--model", "opus"], "claude", CUSTOM],
    [["new", "-m", "go", "--model", ""], "pi"],
    [["new", "-m", "go", "--model", " \t "], "pi"],
    [["new", "-m", "go", "--model", "terra"], "pi", ["provider/model"]],
    [["new", "-m", "go", "--model", "provider/model"], "pi"],
    [["new", "-m", "go", "--effort", "minimal"]],
    [["resume", "s", "-m", "m", "--effort", "minimal"]],
    [["new"]],
    [["resume", "s"]],
    [["new", "--message", "   "]],
    [["resume", "s", "--catchup"]],
    [["new", "--protocol", "plan"]],
    [["new", "--protocol", "plan", "--ticket", "1", "--no-ticket"]],
    [["new", "--no-ticket", "-m", "go"]],
    [["new", "--protocol", "spec", "--ticket", "1"]],
    [["new", "--protocol", "aad", "--no-ticket", "--message", "\t"]],
    [["new", "--protocol", "plan", "--ticket", "../../etc"]],
    [["new", "--protocol", "plan", "--ticket", "a/b"]],
    [["new", "--protocol", "plan", "--ticket", ".."]],
    [["resume", "s", "--ticket", "a/b", "-m", "m"]],
  ])("rejects %j (%s)", (tokens, agent, models) => {
    expect(validate(tokens, agent, models)).toBeDefined();
  });

  // An assistant has no --protocol: the error must not send it to one.
  it.each([[["new"]], [["resume", "s"]], [["new", "--message", "  "]]])(
    "requires a message of an assistant run without naming --protocol: %j",
    (tokens) => {
      const command = parseCodeArgs(tokens, "alignfirst", "assistant");
      if (command.kind !== "session") throw new Error(`expected a session, got ${command.kind}`);
      const error = validateSessionArgs(
        command.args,
        [],
        resolveEfforts("claude", undefined),
        "assistant",
      );
      expect(error).toBeDefined();
      expect(error).not.toContain("--protocol");
    },
  );

  it.each<[string[], CodingAgentId?, string[]?]>([
    [["new", "-m", "go", "--model", "opus"]],
    [["resume", "s", "-m", "m", "--model", "haiku"]],
    [["new", "-m", "go", "--model", "sonnet"], "claude", CUSTOM],
    [["new", "-m", "go", "--model", " provider/model:high "], "pi", [" provider/model:high "]],
    [["new", "-m", "go", "--effort", "high"]],
    [["new", "--catchup", "--ticket", "29"]],
    [["new", "--protocol", "plan", "--ticket", "AB-123_x.4"]],
    [["new", "--protocol", "plan", "--no-ticket"]],
    [["resume", "s", "--protocol", "plan"]],
    [["resume", "s", "--ticket", "1", "-m", "m"]],
  ])("accepts %j (%s)", (tokens, agent, models) => {
    expect(validate(tokens, agent, models)).toBeUndefined();
  });
});

describe("status", () => {
  let dir: string;
  let sessionFilePath: string;
  beforeEach(() => {
    dir = makeTempDir();
    writeConfig(dir, { code: { harness: "claude" } });
    sessionFilePath = join(dir, ".plans", "1", "_sessions", "run.md");
  });

  async function status(tokens: string[]): Promise<string> {
    const stdout = makeSink();
    const stderr = makeSink();
    const code = await main({
      argv: ["node", "alignfirst", "code", "status", ...tokens],
      home: dir,
      stdout,
      stderr,
    });
    expect(code, stderr.text()).toBe(0);
    return stdout.text();
  }

  it("reads status without loading invalid settings", async () => {
    const settingsPath = writeConfig(dir, { code: { harness: "bogus" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeInitialSessionFile(sessionFilePath, statusFrontmatter({ ticket: "1" }));
    applyCompletion(sessionFilePath, {
      status: "succeeded",
      exitReason: "completed",
      endedAt: "2026-08-29T11:56:29.000Z",
      sessionId: "sess-42",
      result: "substantive report",
    });
    expect(await status([sessionFilePath, "--result"])).toContain(
      `${RESULT_MARKER}\nsubstantive report\n`,
    );
    expect(warn).not.toHaveBeenCalled();
    const stderr = makeSink();
    expect(
      await main({
        argv: ["node", "alignfirst", "code", "new", "--protocol", "aad", "--no-ticket", "-m", "go"],
        home: dir,
        stderr,
      }),
    ).toBe(1);
    expect(stderr.text()).toContain(settingsPath);
    expect(
      listSessionRecords(join(dir, ".plans"), readMachineId(alignfirstHomeOf(dir))),
    ).toHaveLength(1);
    warn.mockRestore();
  });

  it("returns only metadata and the authoritative result for every selector", async () => {
    const path = join(dir, ".plans", "1", "_sessions", "20260829-115529.md");
    const unticketed = join(dir, ".plans", "_sessions", "20260829-115529.md");
    for (const file of [path, unticketed]) {
      writeInitialSessionFile(
        file,
        statusFrontmatter({ status: "running", pid: process.pid, meta: "run-key" }),
      );
      appendTranscript(file, `internal transcript${RESULT_MARKER}\nechoed earlier result\n`);
      applyCompletion(file, {
        status: "failed",
        exitReason: "error",
        endedAt: "2026-08-29T11:56:29.000Z",
        sessionId: "sess-42",
        result: "final answer",
      });
    }
    for (const target of [[path], ["--ticket", "1"], ["--no-ticket"], ["--meta", "run-key"]]) {
      const metadata = await status(target);
      const result = await status([...target, "--result"]);
      expect(metadata).not.toContain(RESULT_MARKER);
      expect(result).toBe(`${metadata}${RESULT_MARKER}\nfinal answer\n`);
    }
  });

  it("reads the legacy _aligndev directories beside _sessions", async () => {
    const legacy = join(dir, ".plans", "1", "_aligndev", "20260829-115530.md");
    const current = join(dir, ".plans", "1", "_sessions", "20260829-115529.md");
    writeInitialSessionFile(legacy, statusFrontmatter({ sessionId: "legacy" }));
    writeInitialSessionFile(current, statusFrontmatter({ sessionId: "current" }));
    expect(await status(["--ticket", "1"])).toContain("sessionId: legacy\n");
    expect(await status([current])).toContain("sessionId: current\n");
    expect(await status([legacy])).toContain("sessionId: legacy\n");
  });

  it("omits an echoed Result marker while running and leaves the file untouched", async () => {
    writeInitialSessionFile(
      sessionFilePath,
      statusFrontmatter({
        status: "running",
        pid: process.pid,
        machineId: readMachineId(alignfirstHomeOf(dir)),
      }),
    );
    appendTranscript(sessionFilePath, `internal transcript${RESULT_MARKER}\nnot final\n`);
    const before = readFileSync(sessionFilePath, "utf8");
    const output = await status([sessionFilePath, "--result"]);
    expect(output).toContain("status: running\n");
    expect(output).not.toContain(RESULT_MARKER);
    expect(readFileSync(sessionFilePath, "utf8")).toBe(before);
  });

  it("keeps a terminal file without a Result block metadata-only", async () => {
    writeInitialSessionFile(sessionFilePath, statusFrontmatter({}));
    expect(await status([sessionFilePath, "--result"])).not.toContain(RESULT_MARKER);
  });

  it("returns the reconciled result instead of a stale running echoed marker", async () => {
    writeInitialSessionFile(
      sessionFilePath,
      statusFrontmatter({
        status: "running",
        pid: 2147483647,
        machineId: readMachineId(alignfirstHomeOf(dir)),
      }),
    );
    appendTranscript(sessionFilePath, `${RESULT_MARKER}\nnot final\n`);
    const output = await status([sessionFilePath, "--result"]);
    expect(output).toContain("exitReason: terminated\n");
    expect(output).toContain(RESULT_MARKER);
    expect(output).not.toContain("not final");
    expect(readCompletion(sessionFilePath).frontmatter.exitReason).toBe("terminated");
  });

  it("seals a dead running log under its completed name and resolves the retained path", async () => {
    const runningPath = join(dir, ".plans", "1", "_sessions", "20260829-115529.running.md");
    const completedPath = join(dir, ".plans", "1", "_sessions", "20260829-115529.md");
    writeInitialSessionFile(
      runningPath,
      statusFrontmatter({
        status: "running",
        pid: 2147483647,
        machineId: readMachineId(alignfirstHomeOf(dir)),
      }),
    );
    const target = [".plans/1/_sessions/20260829-115529.running.md"];
    expect(await status(target)).toContain("sessionFile: .plans/1/_sessions/20260829-115529.md\n");
    expect(existsSync(runningPath)).toBe(false);
    expect(readCompletion(completedPath).frontmatter.status).toBe("failed");
    expect(await status(target)).toContain("sessionFile: .plans/1/_sessions/20260829-115529.md\n");
  });

  it.each<[string, () => { target: string; protectedFile?: string }]>([
    [
      "a file outside the session tree",
      () => {
        writeInitialSessionFile(join(dir, "notes.md"), statusFrontmatter({}));
        return { target: "notes.md", protectedFile: join(dir, "notes.md") };
      },
    ],
    ["a missing session file", () => ({ target: ".plans/1/_sessions/run.md" })],
    [
      "a symlink that resolves outside .plans",
      () => {
        mkdirSync(join(dir, ".plans", "1", "_sessions"), { recursive: true });
        const outside = join(dir, "outside.md");
        writeInitialSessionFile(outside, statusFrontmatter({}));
        symlinkSync(outside, sessionFilePath);
        return { target: ".plans/1/_sessions/run.md", protectedFile: outside };
      },
    ],
    [
      "a project file while the sessions live in the companion",
      () => {
        writeInitialSessionFile(sessionFilePath, statusFrontmatter({ ticket: "1" }));
        registerSessionCompanion(dir, dir, join(dir, "companion"));
        return { target: ".plans/1/_sessions/run.md", protectedFile: sessionFilePath };
      },
    ],
  ])("rejects %s", async (_name, setup) => {
    const { target, protectedFile } = setup();
    const before = protectedFile === undefined ? undefined : readFileSync(protectedFile);
    const code = await main({
      argv: ["node", "alignfirst", "code", "status", target],
      home: dir,
      stderr: makeSink(),
    });
    expect(code).toBe(1);
    if (protectedFile !== undefined) expect(readFileSync(protectedFile)).toEqual(before);
    else expect(existsSync(join(dir, target))).toBe(false);
  });

  it("finds a companion run by ticket and prints its absolute path", async () => {
    const companion = makeTempDir();
    const file = join(companion, ".plans", "29", "_sessions", "20260829-115529.md");
    writeInitialSessionFile(file, statusFrontmatter({ ticket: "29" }));
    applyCompletion(file, {
      status: "succeeded",
      exitReason: "completed",
      endedAt: "2026-08-29T11:56:29Z",
      sessionId: "sess-42",
      result: "companion answer",
    });
    registerSessionCompanion(dir, dir, companion);
    const output = await status(["--ticket", "29", "--result"]);
    expect(output).toContain(`sessionFile: ${file}\n`);
    expect(output).toContain(`${RESULT_MARKER}\ncompanion answer\n`);
  });

  it("finds each meta run from any worktree sharing the sessions tree", async () => {
    const sessions = join(dir, "shared");
    const worktrees = [join(dir, "main"), join(dir, "other")];
    for (const [index, meta] of ["run-first", "run-second"].entries()) {
      mkdirSync(worktrees[index]);
      const file = join(sessions, ".plans", "_sessions", `20260829-11553${index}.md`);
      writeInitialSessionFile(
        file,
        statusFrontmatter({
          meta,
          cwd: worktrees[index],
          startedAt: `2026-08-29T11:55:3${index}.000Z`,
        }),
      );
      applyCompletion(file, {
        status: "succeeded",
        exitReason: "completed",
        endedAt: "2026-08-29T11:56:00Z",
        sessionId: meta,
        result: `answer ${meta}`,
      });
    }
    for (const cwd of worktrees) {
      registerSessionCompanion(dir, cwd, sessions);
      for (const meta of ["run-first", "run-second"]) {
        const stdout = makeSink();
        const code = await main({
          argv: ["node", "alignfirst", "code", "status", "--meta", meta, "--result"],
          cwd,
          home: dir,
          stdout,
        });
        expect(code).toBe(0);
        expect(stdout.text()).toContain(`${RESULT_MARKER}\nanswer ${meta}\n`);
      }
    }
  });
});

describe("quota", () => {
  async function runQuota(
    home: string,
    tokens: string[],
    quotaReader: QuotaReader,
    env: NodeJS.ProcessEnv = {},
  ) {
    const stdout = makeSink();
    const code = await main({
      argv: ["node", "alignfirst", "code", "quota", ...tokens],
      env,
      home,
      stdout,
      quotaReader,
    });
    return { code, stdout: stdout.text() };
  }

  function report(text: string): QuotaReport {
    return { text, limits: [] };
  }

  function ageReadings(home: string, minutes: number): void {
    const database = new DatabaseSync(storePath(alignfirstHomeOf(home)));
    try {
      database
        .prepare("UPDATE store SET updated_at = datetime('now', ?)")
        .run(`-${minutes} minutes`);
    } finally {
      database.close();
    }
  }

  it("reads the quota without a plans directory or model discovery", async () => {
    const stdout = makeSink();
    const modelResolver = vi.fn(async () => {
      throw new Error("quota must not discover models");
    });
    const quotaReader = vi.fn(async () => report("Claude Code quota\n\nCurrent session: 25% used"));
    const cwd = makeTempDir();

    expect(
      await main({
        argv: ["node", "alignfirst", "code", "quota"],
        cwd,
        env: { KEEP: "yes" },
        home: makeHome({ code: { harness: "claude", unset: ["SECRET"] } }),
        stdout,
        modelResolver,
        quotaReader,
      }),
    ).toBe(0);
    expect(stdout.text()).toContain("Claude Code quota\n\nCurrent session: 25% used");
    expect(quotaReader).toHaveBeenCalledWith("claude", {
      cwd,
      env: expect.objectContaining({ KEEP: "yes", CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" }),
    });
    expect(modelResolver).not.toHaveBeenCalled();
  });

  it("reads again after 15 minutes or on --refresh, and prints the stored reading before", async () => {
    const home = makeHome({ code: { harness: "claude" } });
    const reader = vi.fn<QuotaReader>().mockResolvedValue(report("reading 3"));
    reader.mockResolvedValueOnce(report("reading 1")).mockResolvedValueOnce(report("reading 2"));

    expect((await runQuota(home, [], reader)).stdout).toContain("reading 1");
    ageReadings(home, 14);
    expect((await runQuota(home, [], reader)).stdout).toContain("reading 1");
    expect(reader).toHaveBeenCalledOnce();

    ageReadings(home, 16);
    expect((await runQuota(home, [], reader)).stdout).toContain("reading 2");
    expect((await runQuota(home, ["--refresh"], reader)).stdout).toContain("reading 3");
  });

  it("reads again when an older CLI stored the reading, without its limits", async () => {
    const home = makeHome({ code: { harness: "claude" } });
    const reader = vi.fn<QuotaReader>().mockResolvedValue(report("reading 2"));
    reader.mockResolvedValueOnce(report("reading 1"));
    await runQuota(home, [], reader);
    const database = new DatabaseSync(storePath(alignfirstHomeOf(home)));
    try {
      database.exec("UPDATE store SET payload = json_remove(payload, '$.limits')");
    } finally {
      database.close();
    }
    expect((await runQuota(home, [], reader)).stdout).toContain("reading 2");
  });

  it("reads again when the quota source of the profile changes", async () => {
    const home = makeHome({ code: { harness: "claude" } });
    const reader: QuotaReader = async (source) => report(`limits of ${source}`);
    await runQuota(home, [], reader);
    writeConfig(home, { code: { harness: "claude", quota: { source: "codex" } } });
    expect((await runQuota(home, [], reader)).stdout).toContain("limits of codex");
  });

  it("reads again under another native directory, which holds another account", async () => {
    const home = makeHome({ code: { harness: "claude" } });
    const reader: QuotaReader = async (_source, { env }) =>
      report(`limits of ${env.CLAUDE_CONFIG_DIR}`);
    for (const directory of ["/first", "/second"]) {
      const { stdout } = await runQuota(home, [], reader, { CLAUDE_CONFIG_DIR: directory });
      expect(stdout).toContain(`limits of ${directory}`);
    }
  });

  it("remembers a failed reading, which fails each call that prints it", async () => {
    const home = makeHome({ code: { harness: "codex" } });
    const reader = vi.fn<QuotaReader>().mockRejectedValue(new Error("limits unavailable"));
    for (let call = 0; call < 2; ++call) {
      const { code, stdout } = await runQuota(home, [], reader);
      expect(code).toBe(1);
      expect(stdout).toContain("limits unavailable");
    }
    expect(reader).toHaveBeenCalledOnce();
  });

  it("reads natively at each call when the store cannot be used", async () => {
    const home = makeHome({ code: { harness: "claude" } });
    writeFileSync(storePath(alignfirstHomeOf(home)), "not a database\n".repeat(200));
    const reader = vi.fn<QuotaReader>().mockResolvedValue(report("current limits"));
    for (let call = 0; call < 2; ++call) {
      const { code, stdout } = await runQuota(home, [], reader);
      expect(code).toBe(0);
      expect(stdout).toContain("current limits");
    }
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("covers every enabled profile that has a quota source", async () => {
    const home = makeHome();
    writeSettings(home, {
      code: {
        profiles: {
          work: { harness: "claude" },
          local: { harness: "pi", quota: { source: "grok" } },
          off: { harness: "codex", disabled: true },
          silent: { harness: "codex", quota: { source: "none" } },
          bare: { harness: "pi" },
        },
      },
    });
    const reader = vi.fn<QuotaReader>(async (source) => report(`limits of ${source}`));
    const { code, stdout } = await runQuota(home, [], reader);
    expect(code).toBe(0);
    expect(reader.mock.calls.map(([source]) => source).toSorted()).toEqual(["claude", "grok"]);
    expect(stdout.indexOf("limits of claude")).toBeGreaterThan(-1);
    expect(stdout.indexOf("limits of grok")).toBeGreaterThan(stdout.indexOf("limits of claude"));
  });
});

describe("models", () => {
  let home: string;
  let memory: Memory;

  beforeEach(() => {
    home = makeHome();
    writeSettings(home, {
      code: {
        profiles: {
          work: { harness: "codex", modelAliases: { fast: "gpt-1.2-luna-fast" } },
          gemini: { harness: "agy" },
        },
      },
    });
    memory = createMemory(alignfirstHomeOf(home));
  });

  afterEach(() => memory.close());

  async function seed(harness: "codex" | "agy", profile: string, models: string[]): Promise<void> {
    await writeModelList(
      memory,
      harness,
      { cwd: home, env: {}, profile },
      { cliVersion: "1.0.0", configDir: null, models },
    );
  }

  async function storedModels(harness: "codex" | "agy", profile: string) {
    return (await readModelList(memory, harness, { cwd: home, env: {}, profile }))?.models;
  }

  async function runModels(
    tokens: string[],
    runners: Partial<Record<"codex" | "agy", ModelCatalogRunner>>,
    lists = createModelLists(memory, runners, async () => "1.0.0"),
  ) {
    const stdout = makeSink();
    const stderr = makeSink();
    const code = await main({
      argv: ["node", "alignfirst", "code", "models", ...tokens],
      env: {},
      home,
      stdout,
      stderr,
      modelLists: lists,
    });
    return { code, stdout: stdout.text(), stderr: stderr.text() };
  }

  function catalogs(codex: string[], agyExitCode = 0) {
    const codexRunner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ models: codex.map((slug) => ({ slug })) }),
      stderr: "",
    }));
    const agyRunner = vi.fn(async () => ({
      exitCode: agyExitCode,
      stdout: "gemini-1-neon-high\tNeon\n",
      stderr: "native-agy-secret\n",
    }));
    return { codex: codexRunner, agy: agyRunner };
  }

  it("reports the model of each name from the remembered lists without a native command", async () => {
    await seed("codex", "work", ["gpt-1.2-sol", "gpt-1.1-sol", "gpt-1.2-luna"]);
    await seed("agy", "gemini", ["gemini-1-neon-high"]);
    const runners = catalogs([]);
    const result = await runModels([], runners);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/sol: gpt-1\.2-sol\b/);
    expect(result.stdout).toMatch(/luna: gpt-1\.2-luna\b/);
    expect(result.stdout).toMatch(/fast: gpt-1\.2-luna-fast\b/);
    expect(result.stdout).toMatch(/neon: gemini-1-neon\b/);
    expect(runners.codex).not.toHaveBeenCalled();
    expect(runners.agy).not.toHaveBeenCalled();
  });

  it("refreshes the other profiles when one fails, and keeps the failing profile's list", async () => {
    await seed("agy", "gemini", ["gemini-1-neon-high"]);
    const runners = catalogs(["gpt-2-sol"], 1);
    const result = await runModels(["--refresh"], runners);
    expect(result.code).toBe(1);
    // The remembered list is fresh: only the refresh runs its catalog.
    expect(runners.agy).toHaveBeenCalledOnce();
    expect(result.stdout + result.stderr).not.toContain("native-agy-secret");
    expect(await storedModels("codex", "work")).toEqual(["gpt-2-sol"]);
    expect(await storedModels("agy", "gemini")).toEqual(["gemini-1-neon-high"]);
  });

  it("fails a refresh that leaves a pattern without a single match, and stores the list", async () => {
    const result = await runModels(["--refresh", "--profile", "work"], catalogs(["gpt-2-sol"]));
    expect(result.code).toBe(1);
    expect(await storedModels("codex", "work")).toEqual(["gpt-2-sol"]);
  });

  it.each<[string, (home: string) => Memory]>([
    ["cannot be opened", (home) => createMemory(alignfirstHomeOf(join(home, "file")))],
    [
      "fails at the first read",
      (home) => {
        mkdirSync(dirname(storePath(alignfirstHomeOf(home))), { recursive: true });
        const database = new DatabaseSync(storePath(alignfirstHomeOf(home)));
        database.exec("PRAGMA user_version = 1");
        database.close();
        return createMemory(alignfirstHomeOf(home));
      },
    ],
  ])("refuses to refresh with a memory that %s", async (_name, open) => {
    writeFileSync(join(home, "file"), "");
    const broken = open(home);
    try {
      const runners = catalogs(["gpt-2-sol"]);
      const result = await runModels(
        ["--refresh"],
        runners,
        createModelLists(broken, runners, async () => "1.0.0"),
      );
      expect(result.code).toBe(1);
      expect(runners.codex).not.toHaveBeenCalled();
      expect(runners.agy).not.toHaveBeenCalled();
    } finally {
      broken.close();
    }
  });
});

describe("resolveTicket", () => {
  function record(overrides: Partial<SessionFrontmatter>): SessionRecord {
    return {
      path: "/proj/.plans/30/_sessions/r.md",
      frontmatter: statusFrontmatter({ sessionId: "abc", ticket: "30", ...overrides }),
    };
  }

  it("prefers the explicit --ticket over resume inheritance and message inference", () => {
    const withResume = parse(["resume", "abc", "--ticket", "9", "--message", "m"]);
    expect(resolveTicket(withResume, [record({})])).toBe("9");

    const withMessage = parse(["new", "--ticket", "9", "--message", "See .plans/2/B2-plan.md"]);
    expect(resolveTicket(withMessage, [])).toBe("9");
  });

  it("resume inherits the latest run's ticket, including null", () => {
    const resume = parse(["resume", "abc", "--message", "m"]);
    const records = [
      record({ ticket: "30", startedAt: "2026-07-01T09:00:00.000Z" }),
      record({ ticket: "31", startedAt: "2026-07-01T10:00:00.000Z" }),
      record({ ticket: "99", sessionId: "other", startedAt: "2026-07-01T12:00:00.000Z" }),
    ];
    expect(resolveTicket(resume, records)).toBe("31");
    const unticketed = record({ ticket: null, startedAt: "2026-07-01T11:00:00.000Z" });
    expect(resolveTicket(resume, [...records, unticketed])).toBeUndefined();
  });

  it.each([
    ["Execute the plan: .plans/2/B2-plan.md", "2"],
    ["Read .plans/2/a.md then .plans/2/b.md", "2"],
    ["See .plans/_sessions/20260706-122913.md", undefined],
    ["Compare .plans/2/a.md with .plans/3/b.md", undefined],
  ])("infers the ticket of %j", (message, expected) => {
    expect(resolveTicket(parse(["new", "--message", message]), [])).toBe(expected);
  });

  it("yields no ticket for a new run without a message", () => {
    expect(resolveTicket(parse(["new"]), [])).toBeUndefined();
  });
});

describe("buildRunConfig", () => {
  const CODE: CodeConfig = {
    harness: "claude",
    profile: null,
    settingsPath: "/home/.alignfirst/settings.json",
    childEnv: {},
    skipPermissions: false,
    unset: [],
  };
  const COMPANION = { dir: "/companions/proj", items: {} };

  function build(overrides: Partial<RunInput>): RunConfig {
    return buildRunConfig({
      role: "agent",
      args: parse(["new", "--message", "go"]),
      code: CODE,
      report: buildReport("/proj", { companion: COMPANION }),
      ticket: undefined,
      awareness: false,
      cwd: "/proj",
      sessionFilePath: "/proj/.plans/_sessions/s.md",
      executableModel: undefined,
      effort: undefined,
      form: "alignfirst",
      env: process.env,
      ...overrides,
    });
  }

  it("puts the effective ticket, not the flag, in the prompt", () => {
    const config = build({
      args: parse(["resume", "abc", "--protocol", "plan", "--ticket", "flag-99"]),
      ticket: "effective-30",
    });
    expect(config.prompt).toContain("effective-30");
    expect(config.prompt).not.toContain("flag-99");
  });

  it.each(["claude", "grok"] as const)("gives %s the companion, whatever it holds", (harness) => {
    for (const items of [{}, { _sessions: "companion" }, { ".plans": "companion" }] as const) {
      const report = buildReport("/proj", { companion: { ...COMPANION, items } });
      expect(build({ code: { ...CODE, harness }, report }).additionalDirectories).toEqual([
        "/companions/proj",
      ]);
    }
  });

  it("adds a linked worktree's git common directory after the companion, for Antigravity", () => {
    const fixture = makeFixture();
    const main = makeRepository(fixture.root, "app");
    addInitialCommit(main);
    const cwd = join(fixture.root, "app-feature");
    addWorktree(main, cwd, "feature");
    const agy = build({ code: { ...CODE, harness: "agy" }, cwd });
    expect(agy.additionalDirectories).toEqual(["/companions/proj", join(main, ".git")]);
    expect(build({ code: { ...CODE, harness: "grok" }, cwd }).additionalDirectories).toEqual([
      "/companions/proj",
    ]);
  });

  it("adds no directory without a companion, or with skipPermissions", () => {
    const report = buildReport("/proj");
    expect(build({ report }).additionalDirectories).toEqual([]);
    const skipped = build({
      code: { ...CODE, skipPermissions: true },
      report: buildReport("/proj", { companion: COMPANION }),
    });
    expect(skipped.additionalDirectories).toEqual([]);
  });
});

describe("checkLaunchGuards", () => {
  const MACHINE = "this-machine";
  const CWD = realpathSync(mkdtempSync(join(tmpdir(), "alignfirst-guards-")));
  const ALIAS = `${CWD}-alias`;
  const OTHER = realpathSync(mkdtempSync(join(tmpdir(), "alignfirst-guards-other-")));
  symlinkSync(CWD, ALIAS);
  afterAll(() => {
    for (const path of [CWD, ALIAS, OTHER]) rmSync(path, { recursive: true, force: true });
  });

  function running(overrides: Partial<SessionFrontmatter>): SessionRecord {
    return {
      path: `/sessions/${overrides.sessionId ?? "run"}.md`,
      frontmatter: statusFrontmatter({
        status: "running",
        protocol: "spec",
        ticket: "30",
        pid: process.pid,
        machineId: MACHINE,
        cwd: CWD,
        sessionId: "abc",
        ...overrides,
      }),
    };
  }

  function done(overrides: Partial<SessionFrontmatter>): SessionRecord {
    return running({ status: "succeeded", pid: null, ...overrides });
  }

  const RESUME = ["resume", "abc", "-m", "go"];
  const PLAN_31 = ["new", "--protocol", "plan", "--ticket", "31"];

  it.each<[string, string[], CodingAgentId, string | undefined, SessionRecord[]]>([
    ["an unknown resume id", ["resume", "zzz", "-m", "go"], "claude", undefined, [done({})]],
    ["a resume without records", RESUME, "claude", undefined, []],
    ["a resume of a running session", RESUME, "claude", undefined, [running({})]],
    [
      "a resume blocked by a dead record of another machine",
      RESUME,
      "claude",
      undefined,
      [running({ pid: 2147483647, machineId: "another-machine" })],
    ],
    [
      "a protocol run blocked by a dead record without a machine",
      PLAN_31,
      "claude",
      "31",
      [running({ pid: 2147483647, machineId: null })],
    ],
    ["a legacy resume", RESUME, "claude", undefined, [done({ agent: null })]],
    ["a cross-agent resume", RESUME, "claude", undefined, [done({ agent: "codex" })]],
    [
      "a resume from another real worktree",
      RESUME,
      "pi",
      undefined,
      [done({ agent: "pi", cwd: OTHER })],
    ],
    ["a protocol run in a busy worktree", PLAN_31, "claude", "31", [running({})]],
    [
      "a protocol run on a ticket busy in another worktree",
      PLAN_31,
      "claude",
      "31",
      [running({ ticket: "31", cwd: "/elsewhere" })],
    ],
  ])("rejects %s", (_name, tokens, agent, ticket, records) => {
    expect(checkLaunchGuards(parse(tokens), agent, CWD, ticket, records, MACHINE)).toBeDefined();
  });

  it.each<[string, string[], string | undefined, SessionRecord[]]>([
    [
      "a protocol run beside another worktree's run",
      PLAN_31,
      "31",
      [running({ cwd: "/elsewhere" })],
    ],
    ["a protocol run beside a plain run", PLAN_31, "31", [running({ protocol: null })]],
    [
      "a protocol run beside a plain resume on its ticket",
      ["new", "--protocol", "plan", "--ticket", "30"],
      "30",
      [running({ protocol: null })],
    ],
    [
      "a --no-ticket protocol run beside another worktree's run",
      ["new", "--protocol", "aad", "--no-ticket", "-m", "go"],
      undefined,
      [running({ cwd: "/elsewhere" })],
    ],
    [
      "a plain resume in a busy worktree",
      ["resume", "done", "-m", "answer"],
      undefined,
      [running({}), done({ sessionId: "done" })],
    ],
    [
      "a plain new run in a busy worktree",
      ["new", "-m", "Execute the plan"],
      undefined,
      [running({})],
    ],
    [
      "a resume from the latest recorded cwd through a symlink alias",
      RESUME,
      undefined,
      [
        done({ agent: "pi", cwd: OTHER, startedAt: "2020-01-01T00:00:00.000Z" }),
        done({ agent: "pi", cwd: ALIAS }),
      ],
    ],
  ])("allows %s", (_name, tokens, ticket, records) => {
    const agent = records.some((record) => record.frontmatter.agent === "pi") ? "pi" : "claude";
    expect(checkLaunchGuards(parse(tokens), agent, CWD, ticket, records, MACHINE)).toBeUndefined();
  });
});

describe("launches", () => {
  let base: string;
  let home: string;
  let project: string;
  let plans: string;
  beforeEach(() => {
    base = makeTempDir();
    home = join(base, "home");
    project = join(base, "project");
    plans = join(project, ".plans");
    mkdirSync(plans, { recursive: true });
    writeConfig(home, { code: { harness: "claude" } });
  });

  async function launch(tokens: string[], options: Partial<MainOptions> & CodeOverrides = {}) {
    const stdout = makeSink();
    const stderr = makeSink();
    const code = await main({
      argv: ["node", "alignfirst", "code", ...tokens],
      cwd: project,
      home,
      modelResolver: async (_agent, model) => model,
      ...options,
      stdout,
      stderr,
    });
    return { code, stdout: stdout.text(), stderr: stderr.text() };
  }

  function newest(): SessionRecord {
    return listSessionRecords(plans, readMachineId(alignfirstHomeOf(home))).reduce((a, b) =>
      a.frontmatter.startedAt >= b.frontmatter.startedAt ? a : b,
    );
  }

  it("records the side ticket it reserves for --no-ticket", async () => {
    mkdirSync(join(plans, "side-6"));
    const result = await launch(["new", "--protocol", "aad", "--no-ticket", "-m", "go"], {
      modelResolver: async () => {
        throw new Error("stop before spawning");
      },
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`Session file: ${join(".plans", "side-7", "_sessions")}`);
    expect(newest().frontmatter).toMatchObject({
      ticket: "side-7",
      command: 'alignfirst code new --protocol aad --no-ticket --message "go"',
    });
  });

  // Without the setting in the prompt of a launch, no agent would ever read its messages.
  it("tells the agent of a launch to check its messages when awareness is on", async () => {
    writeSettings(home, {
      awareness: true,
      code: { fallbackProfile: "test", profiles: { test: { harness: "claude" } } },
    });
    const fake = installFakeClaude(base);
    const result = await launch(["new", "--message", "go"], { env: { PATH: fake.path } });
    expect(result.code, result.stderr).toBe(0);
    expect(fake.received().prompt).toContain("`alignfirst message check`");
  });

  // During its run, a non-interactive assistant is reached through its messages alone, and passes
  // them on to its agents. A dispatcher gets its messages from its supervisor.
  it.each([
    ["a non-interactive assistant", true, {}],
    ["a dispatcher", false, { ALIGNFIRST_DISPATCHER: "1" }],
  ])("while awareness is off, the agent of %s is told to check: %s", async (_name, told, role) => {
    writeSettings(home, {
      code: { fallbackProfile: "test", profiles: { test: { harness: "claude" } } },
    });
    const fake = installFakeClaude(base);
    const env = { PATH: fake.path, ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4", ...role };
    const result = await launch(["new", "--message", "go"], { env });
    expect(result.code, result.stderr).toBe(0);
    expect(fake.received().prompt.includes("`alignfirst message check`")).toBe(told);
  });

  it("sends slash-prefixed Grok messages literally on new and resume", async () => {
    writeConfig(home, { code: { harness: "grok" } });
    const sessionId = "grok-session";
    const fake = installFakeAgent(
      base,
      "grok",
      printJsonLines({ type: "result", session_id: sessionId, is_error: false, result: "Done." }),
    );
    const message = "/compact";
    for (const command of [["new"], ["resume", sessionId]]) {
      const result = await launch([...command, "--message", message], { env: { PATH: fake.path } });
      expect(result.code, result.stderr).toBe(0);
      const { args, prompt } = fake.received();
      expect(prompt).toBe(message);
      expect(args).toContain("--verbatim");
    }
  });

  it("hands a catalog sign-in over to the login instructions with exit 2", async () => {
    const result = await launch(["new", "-m", "go"], {
      modelResolver: async () => {
        throw new ModelSignInRequiredError("secret-catalog-text");
      },
    });
    expect(result.code).toBe(2);
    expect(result.stdout + result.stderr).not.toContain("secret-catalog-text");
    expect(readCompletion(newest().path).frontmatter).toMatchObject({
      status: "failed",
      exitReason: "auth_required",
    });
    expect(readFileSync(newest().path, "utf8")).not.toContain("secret-catalog-text");
  });

  it("resumes a session recorded under _aligndev into _sessions", async () => {
    const legacy = join(plans, "7", "_aligndev", "20260829-115529.md");
    writeInitialSessionFile(
      legacy,
      statusFrontmatter({ sessionId: "session-1", profile: "test", ticket: "7" }),
    );
    const fake = installFakeClaude(base);
    const result = await launch(["resume", "session-1", "-m", "more"], {
      env: { PATH: fake.path },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(dirname(newest().path)).toBe(join(plans, "7", "_sessions"));
  });

  it("finds a resumed run by the --meta key of its session", async () => {
    const run = (tokens: string[], answer: string) => {
      const fake = installFakeClaude(
        base,
        printJsonLines({ type: "result", session_id: "session-1", result: answer }),
      );
      return launch(tokens, { env: { PATH: fake.path } });
    };
    expect((await run(["new", "-m", "go", "--meta", "k"], "first answer")).code).toBe(0);
    expect((await run(["resume", "session-1", "-m", "more"], "second answer")).code).toBe(0);
    const status = await launch(["status", "--meta", "k", "--result"]);
    expect(status.stdout).toContain("second answer");
  });

  describe("an ignored profile", () => {
    // `broken` fails a load-time check: the load ignores it with one warning.
    const PROFILES = {
      valid: { harness: "claude" },
      broken: { harness: "claude", defaultEffort: "minimal" },
    };
    let warn: MockInstance<typeof console.warn>;
    beforeEach(() => {
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    function expectOneWarning(path: string): void {
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("code.profiles.broken"));
      expect(warn.mock.calls[0]?.[0]).toContain(path);
    }

    it("leaves a valid profile selectable", async () => {
      const path = writeSettings(home, { code: { profiles: PROFILES } });
      const fake = installFakeClaude(base);
      const result = await launch(["new", "-m", "go", "--profile", "valid"], {
        env: { PATH: fake.path },
      });
      expect(result.code, result.stderr).toBe(0);
      expect(newest().frontmatter.profile).toBe("valid");
      expectOneWarning(path);
    });

    it.each<[string, object, string[], NodeJS.ProcessEnv]>([
      ["--profile", {}, ["--profile", "broken"], {}],
      ["an automatic selection", {}, [], { CLAUDECODE: "1" }],
      [
        "a defaultAgentProfile",
        { profiles: { ...PROFILES, own: { harness: "claude", defaultAgentProfile: "broken" } } },
        ["--profile", "valid"],
        {},
      ],
      ["code.fallbackProfile", { fallbackProfile: "broken" }, ["--profile", "valid"], {}],
    ])("fails %s that reaches it and launches nothing", async (_origin, code, args, env) => {
      const path = writeSettings(home, { code: { profiles: PROFILES, ...code } });
      const fake = installFakeClaude(base);
      const result = await launch(["new", "-m", "go", ...args], {
        env: { PATH: fake.path, ...env },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("code.profiles.broken");
      expect(result.stderr).toContain(path);
      expect(listSessionRecords(plans, readMachineId(alignfirstHomeOf(home)))).toEqual([]);
      expectOneWarning(path);
    });
  });

  describe("model selection", () => {
    let fake: FakeAgent;
    beforeEach(() => {
      writeConfig(home, {
        code: { harness: "claude", defaultModel: "sonnet", defaultEffort: "low" },
      });
      fake = installFakeClaude(base);
    });

    // The value of each option the agent received.
    async function received(tokens: string[]) {
      const result = await launch(tokens, { env: { PATH: fake.path } });
      expect(result.code, result.stderr).toBe(0);
      const { args } = fake.received();
      const value = (option: string) =>
        args.includes(option) ? args[args.indexOf(option) + 1] : undefined;
      return { model: value("--model"), effort: value("--effort") };
    }

    it("starts a new session with the profile defaults and records them", async () => {
      expect(await received(["new", "-m", "go"])).toEqual({ model: "sonnet", effort: "low" });
      expect(newest().frontmatter).toMatchObject({
        model: "sonnet",
        effort: "low",
        command: 'alignfirst code new --message "go"',
      });
    });

    it("lets --model and --effort override the profile defaults", async () => {
      expect(await received(["new", "-m", "go", "--model", "haiku", "--effort", "max"])).toEqual({
        model: "haiku",
        effort: "max",
      });
      expect(newest().frontmatter).toMatchObject({ model: "haiku", effort: "max" });
    });

    it.each([
      ["haiku", "high"],
      [null, null],
    ])("resumes with the latest run's model %j and effort %j", async (model, effort) => {
      writeInitialSessionFile(
        join(plans, "_sessions", "old.md"),
        statusFrontmatter({
          sessionId: "abc",
          profile: "test",
          model: "opus",
          effort: "max",
          startedAt: "2026-08-29T10:00:00.000Z",
        }),
      );
      writeInitialSessionFile(
        join(plans, "_sessions", "latest.md"),
        statusFrontmatter({ sessionId: "abc", profile: "test", model, effort }),
      );
      expect(await received(["resume", "abc", "-m", "more"])).toEqual({
        model: model ?? undefined,
        effort: effort ?? undefined,
      });
      expect(newest().frontmatter).toMatchObject({ model, effort });
    });
  });

  describe("companion projects", () => {
    const companion = () => join(base, "companion");

    function registerCompanion(items: object): void {
      execGit(project, "init", "--quiet");
      writeRegistry(home, { projects: { [project]: { dir: companion(), items } } });
    }

    it("adds the companion directory and the project context for the agent", async () => {
      mkdirSync(join(companion(), ".plans"), { recursive: true });
      registerCompanion({ ".plans": "companion" });
      const fake = installFakeClaude(base);

      const started = await launch(["new", "-m", "go"], { env: { PATH: fake.path } });
      expect(started.code, started.stderr).toBe(0);
      const first = fake.received();
      expect(first.prompt).toContain("# Project Conventions");
      expect(first.prompt).toMatch(/go$/);
      expect(first.args).toEqual(expect.arrayContaining(["--add-dir", companion()]));

      const resumed = await launch(["resume", "session-1", "-m", "more"], {
        env: { PATH: fake.path },
      });
      expect(resumed.code, resumed.stderr).toBe(0);
      const second = fake.received();
      expect(second.prompt).toBe("more");
      expect(second.args).toEqual(expect.arrayContaining(["--add-dir", companion()]));
    });

    it("adds the companion without the project context when it holds only sessions", async () => {
      mkdirSync(join(companion(), ".plans"), { recursive: true });
      registerCompanion({ ".plans": "project", _sessions: "companion" });
      const fake = installFakeClaude(base);
      const started = await launch(["new", "-m", "go"], { env: { PATH: fake.path } });
      expect(started.code, started.stderr).toBe(0);
      const { prompt, args } = fake.received();
      expect(prompt).not.toContain("# Project Conventions");
      expect(args).toEqual(expect.arrayContaining(["--add-dir", companion()]));
    });

    it("creates a missing companion directory before adding it", async () => {
      registerCompanion({ ".plans": "project" });
      const fake = installFakeClaude(base);
      const started = await launch(["new", "-m", "go"], { env: { PATH: fake.path } });
      expect(started.code, started.stderr).toBe(0);
      expect(existsSync(companion())).toBe(true);
      expect(fake.received().args).toEqual(expect.arrayContaining(["--add-dir", companion()]));
    });

    it("rejects a sibling companion for a new Grok auto-mode run without reserving a ticket or writing a session", async () => {
      registerCompanion({ ".plans": "project", _sessions: "companion" });
      writeConfig(home, { code: { harness: "grok", defaultModel: "grok" } });
      const modelResolver = vi.fn<ExecutableModelResolver>(async () => {
        throw new ModelSignInRequiredError("unexpected catalog call");
      });

      const result = await launch(
        ["new", "--protocol", "aad", "--no-ticket", "--profile", "test", "-m", "go"],
        { modelResolver },
      );

      expect(existsSync(join(plans, "side-1"))).toBe(false);
      expect(existsSync(companion())).toBe(false);
      expect(existsSync(join(home, ".alignfirst", "machine-id"))).toBe(false);
      expect(modelResolver).not.toHaveBeenCalled();
      expect(result.code, result.stderr).toBe(1);
      expect(result.stderr).toContain(companion());
    });
  });

  describe("quiet execution", () => {
    async function quietLaunch(tokens: string[], body: string) {
      const fake = installFakeClaude(base, body);
      const result = await launch(tokens, { env: { PATH: fake.path } });
      const record = newest();
      return { ...result, file: record.path, completion: readCompletion(record.path) };
    }

    it("retains control lines on quiet new/resume and records the flag", async () => {
      const body = printJsonLines(
        { type: "assistant", message: { content: [{ type: "text", text: "private transcript" }] } },
        { type: "result", session_id: "session-1", result: "final answer" },
      );
      const started = await quietLaunch(["new", "-m", "go", "--quiet"], body);
      expect(started.code).toBe(0);
      // The code guide consumes both control lines.
      expect(started.stdout.split("\n").filter((line) => line !== "")).toEqual([
        `Session file: ${relative(project, started.file).replace(/\.md$/, ".running.md")}`,
        "Session ID: session-1",
      ]);
      expect(started.stderr).toBe("");
      expect(started.completion.result).toBe("final answer");
      expect(started.completion.frontmatter.command).toContain("--quiet");
      expect(readFileSync(started.file, "utf8")).toContain("private transcript");
      const resumed = await quietLaunch(["resume", "session-1", "-m", "more", "--quiet"], body);
      expect(resumed.code).toBe(0);
      expect(resumed.stdout.split("\n").filter((line) => line !== "")).toEqual([
        `Session file: ${relative(project, resumed.file).replace(/\.md$/, ".running.md")}`,
      ]);
      expect(resumed.completion.frontmatter.command).toContain("--quiet");
    });

    it.each([
      [
        "stderr",
        `printf '%s' ${quote("service unavailable: credential-must-stay-private".repeat(200))} >&2\nexit 7`,
      ],
      [
        "incomplete",
        printJsonLines({
          type: "assistant",
          message: { content: [{ type: "text", text: "internal-only" }] },
        }),
      ],
    ])("keeps %s failures durable with bounded quiet diagnostics", async (_name, body) => {
      const result = await quietLaunch(["new", "-m", "go", "--quiet"], body);
      expect(result.code).toBe(1);
      expect(result.completion.frontmatter).toMatchObject({
        status: "failed",
        exitReason: "error",
      });
      expect(result.stderr).toContain(`Session file: ${relative(project, result.file)}\n`);
      expect(result.stderr).not.toContain("credential-must-stay-private");
      expect(result.stdout).not.toContain("internal-only");
      expect(result.stdout.length + result.stderr.length).toBeLessThan(700);
    });

    it("keeps authentication exit 2 and records the login command in the durable result", async () => {
      const result = await quietLaunch(
        ["new", "-m", "go", "--quiet"],
        printJsonLines(
          { type: "assistant", error: "authentication_failed" },
          { type: "result", is_error: true, result: "credential-must-stay-private".repeat(200) },
        ),
      );
      expect(result.code).toBe(2);
      expect(result.completion.frontmatter).toMatchObject({
        status: "failed",
        exitReason: "auth_required",
      });
      expect(result.stderr).not.toContain("credential-must-stay-private");
      expect(result.stdout.length + result.stderr.length).toBeLessThan(1500);
      const login = result.stderr.split("\n").find((line) => line.includes(project));
      expect(login).toBeDefined();
      expect(result.completion.result).toContain(login);
    });
  });

  describe("pi", () => {
    let fake: FakeAgent;
    beforeEach(() => {
      writeConfig(home, { code: { harness: "pi" } });
      fake = installFakePi(base, "pi-session", [
        [
          {
            type: "message_end",
            message: {
              role: "assistant",
              stopReason: "stop",
              content: [{ type: "text", text: "private pi answer" }],
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
            },
          },
          { type: "agent_settled", aborted: false },
        ],
      ]);
    });

    it("starts quietly with native selectors and resumes the exact session with inherited models", async () => {
      const selected = "provider/model:high";
      writeConfig(home, { code: { harness: "pi", models: [selected] } });
      const env = { PATH: fake.path };
      const first = await launch(["new", "-m", "go", "--model", selected, "--quiet"], { env });
      expect(first.code, first.stderr).toBe(0);
      expect(first.stdout).toContain("Session ID: pi-session");
      expect(first.stdout).not.toContain("private pi answer");
      expect(fake.received().args).toEqual(["--mode", "rpc", "--model", selected]);
      expect(fake.received().prompt).toMatch(/go$/);
      expect(readCompletion(newest().path)).toMatchObject({
        frontmatter: { agent: "pi", model: selected },
        result: "private pi answer",
      });
      writeConfig(home, {
        code: { harness: "pi", models: [selected, "other/model"], defaultModel: "other/model" },
      });
      const resumed = await launch(["resume", "pi-session", "-m", "more", "--quiet"], { env });
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(fake.received().args).toEqual([
        "--mode",
        "rpc",
        "--model",
        selected,
        "--session",
        "pi-session",
      ]);
      expect(newest().frontmatter.model).toBe(selected);
    });

    it("hands the resolver the selector of the chosen name", async () => {
      writeConfig(home, {
        code: {
          harness: "pi",
          modelFamilies: { gpt: "openai" },
          modelAliases: { sol: "openai/gpt-1.2-sol-healthcare", small: "luna" },
        },
      });
      const modelResolver = vi.fn<ExecutableModelResolver>(async () => undefined);
      for (const model of ["terra", "sol", "small"]) {
        const result = await launch(["new", "-m", "go", "--model", model], {
          env: { PATH: fake.path },
          modelResolver,
        });
        expect(result.code, result.stderr).toBe(0);
      }
      expect(modelResolver.mock.calls.map(([, selector]) => selector)).toEqual([
        "openai/gpt-{latest}-terra",
        "openai/gpt-1.2-sol-healthcare",
        "openai/gpt-{latest}-luna",
      ]);
    });

    // An undeclared profile runs Pi's own default.
    it("prepares a missing companion only on launch", async () => {
      const companion = join(base, "companion");
      execGit(project, "init", "--quiet");
      writeRegistry(home, {
        projects: { [project]: { dir: companion, items: { ".plans": "project" } } },
      });
      const env = { PATH: fake.path };
      expect((await launch(["status", "--no-ticket"], { env })).code).toBe(1);
      expect(existsSync(companion)).toBe(false);
      const result = await launch(["new", "-m", "go"], { env });
      expect(result.code, result.stderr).toBe(0);
      expect(existsSync(companion)).toBe(true);
      expect(fake.received().args).toEqual(["--mode", "rpc"]);
    });
  });
});

describe("assistant runs", () => {
  const CALLER = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "caller" };
  let base: string;
  let home: string;
  let project: string;
  let plans: string;
  let fake: FakeAgent;
  beforeEach(() => {
    base = makeTempDir();
    home = join(base, "home");
    project = join(base, "project");
    plans = join(project, ".plans");
    mkdirSync(plans, { recursive: true });
    writeConfig(home, { code: { harness: "claude" } });
    const bin = join(base, "bin");
    // The fake records the role variables it receives and the live registry while it runs.
    fake = installFakeAgent(
      base,
      "claude",
      `printf '%s\\n' "id=\${ALIGNFIRST_ASSISTANT_ID-}" "dispatcher=\${ALIGNFIRST_DISPATCHER-}" "dispatched=\${ALIGNFIRST_DISPATCHED-}" "delegated=\${ALIGNFIRST_DELEGATED_AGENT-}" "agent=\${ALIGNFIRST_AGENT_ID-}" > ${quote(join(bin, "role.txt"))}
cat "$HOME"/.alignfirst/activity/*.json > ${quote(join(bin, "activity.json"))}
${CLAUDE_RESULT}`,
    );
  });

  async function run(
    group: "assistant" | "code",
    tokens: string[],
    env: NodeJS.ProcessEnv = {},
    cwd = project,
  ) {
    const stdout = makeSink();
    const stderr = makeSink();
    const code = await main({
      argv: ["node", "alignfirst", group, ...tokens],
      cwd,
      home,
      env: { PATH: fake.path, ...CALLER, ...env },
      modelResolver: async (_agent, model) => model,
      stdout,
      stderr,
    });
    return { code, stdout: stdout.text(), stderr: stderr.text() };
  }

  function records(): SessionRecord[] {
    return listSessionRecords(plans, readMachineId(alignfirstHomeOf(home)));
  }

  function newest(): SessionRecord {
    return records().reduce((a, b) => (a.frontmatter.startedAt >= b.frontmatter.startedAt ? a : b));
  }

  function received(name: string): string {
    return readFileSync(join(base, "bin", name), "utf8");
  }

  async function startAssistant(tokens: string[] = [], env: NodeJS.ProcessEnv = {}) {
    const result = await run("assistant", ["new", "-m", "go", ...tokens], env);
    expect(result.code, result.stderr).toBe(0);
    return newest();
  }

  const REFUSED: [string, NodeJS.ProcessEnv][] = [
    ["a delegated agent", { ALIGNFIRST_DELEGATED_AGENT: "1" }],
    ["an assistant on a ticket", { ALIGNFIRST_ASSISTANT_ID: "a1b2c3d4" }],
    ["an OpenClaw assistant", { ALIGNFIRST_ASSISTANT_HARNESS: "openclaw" }],
  ];

  // A missing guard lets any assistant start assistants, without limit.
  it.each(REFUSED)("refuses new and resume to %s", async (_caller, env) => {
    await startAssistant();
    const before = records().length;
    for (const tokens of [
      ["new", "-m", "go", "--profile", "test"],
      ["resume", "session-1", "-m", "more", "--profile", "test"],
    ]) {
      expect((await run("assistant", tokens, env)).code).toBe(1);
    }
    expect(records()).toHaveLength(before);
  });

  it.each(REFUSED.slice(1))("prints the help of assistant new to %s", async (_caller, env) => {
    const result = await run("assistant", ["new", "--help"], env);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("assistant new");
  });

  it.each(REFUSED)("keeps status and tree available to %s", async (_caller, env) => {
    await startAssistant();
    for (const tokens of [["status", "--no-ticket"], ["tree"]]) {
      const result = await run("assistant", tokens, env);
      expect(result.code, result.stderr).toBe(0);
    }
  });

  it("selects among agent runs for code status --ticket", async () => {
    const sessions = join(plans, "7", "_sessions");
    writeInitialSessionFile(
      join(sessions, "20260829-115529.md"),
      statusFrontmatter({ ticket: "7", sessionId: "agent-session" }),
    );
    writeInitialSessionFile(
      join(sessions, "20260829-120000.assistant.md"),
      statusFrontmatter({ ticket: "7", sessionId: "assistant-session", role: "assistant" }),
    );
    const result = await run("code", ["status", "--ticket", "7"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("sessionId: agent-session");
  });

  it.each<["assistant" | "code", string, string]>([
    ["code", "assistant-session", "alignfirst assistant resume"],
    ["assistant", "agent-session", "alignfirst code resume"],
  ])("refuses %s resume of a session of the other role", async (group, sessionId, command) => {
    const sessions = join(plans, "_sessions");
    writeInitialSessionFile(
      join(sessions, "20260829-115529.md"),
      statusFrontmatter({ sessionId: "agent-session", protocol: null }),
    );
    writeInitialSessionFile(
      join(sessions, "20260829-120000.assistant.md"),
      statusFrontmatter({
        sessionId: "assistant-session",
        protocol: null,
        role: "assistant",
        assistantId: "1a2b3c4d",
      }),
    );
    const result = await run(group, ["resume", sessionId, "-m", "more"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(command);
    expect(records()).toHaveLength(2);
  });

  // Its supervisor alone runs a dispatcher: a second process would act under the same identity.
  it("refuses to resume a dispatcher session", async () => {
    writeInitialSessionFile(
      join(plans, "_sessions", "20260829-120000.assistant.md"),
      statusFrontmatter({
        sessionId: "dispatcher-session",
        protocol: null,
        role: "assistant",
        assistantId: "1a2b3c4d",
        dispatcher: true,
      }),
    );
    const result = await run("assistant", ["resume", "dispatcher-session", "-m", "more"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("alignfirst dispatcher run");
    expect(records()).toHaveLength(1);
  });

  // A new identity would orphan the assistant's watches.
  it("resumes with the recorded identity, under the current caller", async () => {
    const started = await startAssistant();
    const { assistantId } = started.frontmatter;
    expect(assistantId).toMatch(/^[0-9a-f]{8}$/);
    const resumed = await run("assistant", ["resume", "session-1", "-m", "more"], {
      CLAUDE_CODE_SESSION_ID: "other-caller",
    });
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(received("role.txt")).toBe(
      `id=${assistantId}\ndispatcher=\ndispatched=\ndelegated=\nagent=\n`,
    );
    expect(newest().frontmatter).toMatchObject({
      role: "assistant",
      assistantId,
      dispatcher: false,
      owner: "claude:other-caller",
    });
  });

  // The session keeps the guide of a dispatched assistant, which waits for its comments as messages.
  it("opens the first resume by hand of a dispatched session with a run context", async () => {
    writeInitialSessionFile(
      join(plans, "_sessions", "20260829-120000.assistant.md"),
      statusFrontmatter({
        sessionId: "session-1",
        protocol: null,
        role: "assistant",
        assistantId: "1a2b3c4d",
        owner: "assistant:0f0f0f0f",
      }),
    );
    const resume = () => run("assistant", ["resume", "session-1", "-m", "more"]);

    const first = await resume();
    expect(first.code, first.stderr).toBe(0);
    expect(fake.received().prompt).toMatch(/^## Run context\n.*\nmore$/s);

    const second = await resume();
    expect(second.code, second.stderr).toBe(0);
    expect(fake.received().prompt).toBe("more");
  });

  // A resume by hand may fail before its prompt reaches the session, which then still waits for its
  // comments as messages.
  it("gives the run context again after a resume by hand that failed", async () => {
    const record = (name: string, overrides: Partial<SessionFrontmatter>) =>
      writeInitialSessionFile(
        join(plans, "_sessions", name),
        statusFrontmatter({
          sessionId: "session-1",
          protocol: null,
          role: "assistant",
          assistantId: "1a2b3c4d",
          ...overrides,
        }),
      );
    record("20260829-120000.assistant.md", { owner: "assistant:0f0f0f0f" });
    record("20260829-130000.assistant.md", {
      owner: "claude:caller",
      status: "failed",
      startedAt: "2026-08-29T13:00:00.000Z",
    });
    const result = await run("assistant", ["resume", "session-1", "-m", "more"]);
    expect(result.code, result.stderr).toBe(0);
    expect(fake.received().prompt).toMatch(/^## Run context\n.*\nmore$/s);
  });

  // A new ID on resume would lose the messages and the watches of the agent.
  it("gives a coding agent an ID that its records hold and its resumes keep", async () => {
    const started = await run("code", ["new", "-m", "go"]);
    expect(started.code, started.stderr).toBe(0);
    const { agentId } = newest().frontmatter;
    expect(agentId).toMatch(/^[0-9a-f]{8}$/);
    expect(received("role.txt")).toBe(
      `id=\ndispatcher=\ndispatched=\ndelegated=1\nagent=${agentId}\n`,
    );
    expect(JSON.parse(received("activity.json"))).toMatchObject({ kind: "agent", agentId });

    const resumed = await run("code", ["resume", "session-1", "-m", "more"]);
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(records().map(({ frontmatter }) => frontmatter.agentId)).toEqual([agentId, agentId]);
    expect(received("role.txt")).toContain(`agent=${agentId}\n`);
  });

  it("gives a new ID to a resumed coding agent whose record has none", async () => {
    writeInitialSessionFile(
      join(plans, "_sessions", "20260829-115529.md"),
      statusFrontmatter({ sessionId: "session-1", protocol: null }),
    );
    const resumed = await run("code", ["resume", "session-1", "-m", "more"]);
    expect(resumed.code, resumed.stderr).toBe(0);
    const { agentId } = newest().frontmatter;
    expect(agentId).toMatch(/^[0-9a-f]{8}$/);
    expect(received("role.txt")).toContain(`agent=${agentId}\n`);
  });

  it("holds a registry record while it runs, and none after", async () => {
    const started = await startAssistant(["--ticket", "7"]);
    expect(JSON.parse(received("activity.json"))).toMatchObject({
      kind: "assistant",
      owner: "claude:caller",
      assistantId: started.frontmatter.assistantId,
      ticket: "7",
      sessionFile: started.path.replace(/\.md$/, ".running.md"),
    });
    expect(listActivity(alignfirstHomeOf(home))).toEqual([]);
  });

  it("completes code new and resume when the activity registry cannot be written", async () => {
    fake = installFakeClaude(base);
    mkdirSync(join(home, ".alignfirst"), { recursive: true });
    writeFileSync(join(home, ".alignfirst", "activity"), "not a directory\n");

    const started = await run("code", ["new", "-m", "go"]);
    expect(started.code, started.stderr).toBe(0);
    expect(newest().frontmatter.status).toBe("succeeded");

    const resumed = await run("code", ["resume", "session-1", "-m", "more"]);
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(newest().frontmatter.status).toBe("succeeded");
  });

  it("completes code new when activity cleanup fails during the run", async () => {
    const activityDir = join(home, ".alignfirst", "activity");
    fake = installFakeClaude(base, `chmod 500 ${quote(activityDir)}\n${CLAUDE_RESULT}`);

    try {
      const started = await run("code", ["new", "-m", "go"]);
      expect(started.code, started.stderr).toBe(0);
      expect(newest().frontmatter.status).toBe("succeeded");
    } finally {
      if (existsSync(activityDir)) chmodSync(activityDir, 0o700);
    }
  });
});

function statusFrontmatter(overrides: Partial<SessionFrontmatter>): SessionFrontmatter {
  return {
    status: "succeeded",
    role: "agent",
    agent: "claude",
    profile: null,
    protocol: "review",
    ticket: null,
    model: null,
    effort: null,
    sessionId: "sess-42",
    command: "alignfirst code new --protocol review",
    meta: null,
    assistantId: null,
    agentId: null,
    owner: null,
    dispatcher: false,
    pid: null,
    pidStartTime: null,
    machineId: "test-machine",
    cwd: null,
    startedAt: "2026-08-29T11:55:29.000Z",
    endedAt: "2026-08-29T11:56:29.000Z",
    exitReason: "completed",
    limitResetsAt: null,
    contextTokens: null,
    contextCompacted: false,
    contextTokensError: null,
    ...overrides,
  };
}
