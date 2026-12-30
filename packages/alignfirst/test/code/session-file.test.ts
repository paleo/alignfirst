import type * as FileSystem from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appendTranscript,
  applyCompletion,
  createSessionFile,
  findNewestSessionFile,
  formatResults,
  type SessionFrontmatter,
  listSessionRecords,
  parseFrontmatter,
  readCompletion,
  reconcileSessionFile,
  resolveSessionFilePath,
  RESULT_MARKER,
  serializeFrontmatter,
  writeInitialSessionFile,
} from "../../src/code/session-file.js";
import { CODING_AGENT_IDS } from "../../src/harness/registry.js";
import { readPidStartTime } from "../../src/process-probe.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof FileSystem>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), writeFileSync: vi.fn(fs.writeFileSync) };
});

const FIXED_DATE = new Date(2026, 6, 1, 9, 15, 3); // local 2026-07-01 09:15:03
const MACHINE_ID = "test-machine";
// Above the Linux pid limit: never a live process.
const DEAD_PID = 2147483647;

describe("formatResults", () => {
  it("leaves a single response unchanged", () => {
    expect(formatResults([], "x")).toBe("x");
  });

  it("joins completed responses oldest first", () => {
    expect(formatResults(["first", "second"], "third")).toBe(
      "first\n\n---- Later result ----\n\nsecond\n\n---- Later result ----\n\nthird",
    );
  });
});

function makeFrontmatter(overrides?: Partial<SessionFrontmatter>): SessionFrontmatter {
  return {
    status: "running",
    role: "agent",
    agent: "claude",
    profile: null,
    protocol: "spec",
    ticket: "29",
    model: null,
    effort: null,
    sessionId: null,
    command: "alignfirst code new --protocol spec --ticket 29",
    meta: null,
    assistantId: null,
    agentId: null,
    owner: null,
    dispatcher: false,
    pid: null,
    pidStartTime: null,
    machineId: MACHINE_ID,
    cwd: null,
    startedAt: "2026-07-01T09:15:03.000Z",
    endedAt: null,
    exitReason: null,
    limitResetsAt: null,
    contextTokens: null,
    contextCompacted: false,
    contextTokensError: null,
    ...overrides,
  };
}

describe("resolveSessionFilePath", () => {
  const sessionsDir = join("/proj", ".plans");

  it.each([
    ["29", join(sessionsDir, "29", "_sessions", "20260701-091503.running.md")],
    [undefined, join(sessionsDir, "_sessions", "20260701-091503.running.md")],
  ])("places a run of ticket %j in its _sessions directory", (ticket, expected) => {
    expect(resolveSessionFilePath(sessionsDir, ticket, FIXED_DATE, () => false)).toBe(expected);
  });

  it("appends a numeric suffix on same-second collisions, running or completed", () => {
    const taken = new Set([
      join(sessionsDir, "29", "_sessions", "20260701-091503.running.md"),
      join(sessionsDir, "29", "_sessions", "20260701-091503-2.md"),
    ]);
    const path = resolveSessionFilePath(sessionsDir, "29", FIXED_DATE, (p) => taken.has(p));
    expect(path).toBe(join(sessionsDir, "29", "_sessions", "20260701-091503-3.running.md"));
  });
});

describe("frontmatter serialization", () => {
  const frontmatter = makeFrontmatter({
    command: 'alignfirst code new --protocol spec --ticket 29 --message "do: it"',
    meta: "thread:room-1/abc.def",
    role: "assistant",
    assistantId: "1a2b3c4d",
    owner: "claude:session-1",
    dispatcher: true,
    pid: 12345,
    pidStartTime: "98765",
    cwd: "/home/user/proj",
  });

  it("round-trips through parseFrontmatter", () => {
    const block = serializeFrontmatter(frontmatter)
      .replace(/^---\n/, "")
      .replace(/\n---\n$/, "");
    expect(parseFrontmatter(block)).toEqual(frontmatter);
  });

  it.each(["line\r\nbreak", "next\u0085line"])(
    "round-trips embedded controls in all string metadata: %j",
    (value) => {
      const metadata = makeFrontmatter({
        profile: value,
        model: value,
        sessionId: value,
        command: value,
        meta: value,
        cwd: value,
        contextTokensError: value,
      });
      const block = serializeFrontmatter(metadata)
        .replace(/^---\n/, "")
        .replace(/\n---\n$/, "");
      expect(parseFrontmatter(block)).toEqual(metadata);
      expect(block.split("\n")).toHaveLength(Object.keys(metadata).length);
    },
  );

  it.each(CODING_AGENT_IDS)("round-trips %s identity", (agent) => {
    const block = serializeFrontmatter({ ...frontmatter, agent });
    expect(parseFrontmatter(block).agent).toBe(agent);
  });

  // A record written before the assistant role is an agent run of `code status`.
  it("reads a record without a role as an agent record", () => {
    expect(parseFrontmatter("status: succeeded")).toMatchObject({
      role: "agent",
      assistantId: null,
      owner: null,
      dispatcher: false,
    });
  });

  it("reads omitted historical profile/agent/machine/effort fields as null", () => {
    expect(parseFrontmatter("status: succeeded").machineId).toBeNull();
    expect(parseFrontmatter("status: succeeded").effort).toBeNull();
    expect(parseFrontmatter("status: succeeded").agent).toBeNull();
    expect(parseFrontmatter("status: succeeded").profile).toBeNull();
    expect(
      parseFrontmatter(serializeFrontmatter({ ...frontmatter, profile: "work account" })).profile,
    ).toBe("work account");
  });

  it("round-trips the context size", () => {
    const block = serializeFrontmatter(makeFrontmatter({ contextTokens: 162_400 }))
      .replace(/^---\n/, "")
      .replace(/\n---\n$/, "");
    expect(parseFrontmatter(block).contextTokens).toBe(162_400);
  });

  it.each([
    ["contextTokens", "lots"],
    ["pid", "not-a-number"],
    ["pid", "-1"],
    ["pid", "1.5"],
    ["pid", undefined],
  ] as const)("parses an invalid or absent %s %j as null", (key, value) => {
    const line = value === undefined ? "" : `\n${key}: ${value}`;
    expect(parseFrontmatter(`status: running${line}`)[key]).toBeNull();
  });

  it("keeps a malformed quoted value as raw text instead of throwing", () => {
    // A partially-written file may hold an unterminated quoted value; parsing must not crash.
    const parsed = parseFrontmatter('status: running\ncommand: "unterminated');
    expect(parsed.status).toBe("running");
    expect(parsed.command).toBe('"unterminated');
  });
});

describe("session file lifecycle", () => {
  let dir: string;
  let sessionFilePath: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alignfirst-session-"));
    sessionFilePath = join(dir, "session.md");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("retries an atomic claim lost after path selection, preserving both runs and results", () => {
    const original = vi.mocked(writeFileSync).getMockImplementation();
    if (!original) throw new Error("Missing filesystem implementation.");
    const first = resolveSessionFilePath(dir, undefined, FIXED_DATE);
    vi.mocked(writeFileSync).mockImplementationOnce((path, ...args) => {
      expect(path).toBe(first);
      original(path, `${serializeFrontmatter(makeFrontmatter({ meta: "winner" }))}\n`);
      return original(path, ...args);
    });
    const second = createSessionFile(
      dir,
      undefined,
      FIXED_DATE,
      makeFrontmatter({ meta: "retry" }),
    );
    expect(second).not.toBe(first);
    expect(second).toBe(first.replace(/\.running\.md$/, "-2.running.md"));
    for (const [path, key, other] of [
      [first, "winner", "retry"],
      [second, "retry", "winner"],
    ]) {
      appendTranscript(path, `PRIVATE:${key}\n`);
      const completed = applyCompletion(path, {
        status: "succeeded",
        endedAt: FIXED_DATE.toISOString(),
        exitReason: "completed",
        sessionId: key,
        result: `FINAL:${key}`,
      });
      expect(completed).toBe(path.replace(/\.running\.md$/, ".md"));
      expect(existsSync(path)).toBe(false);
      expect(readCompletion(completed)).toMatchObject({
        frontmatter: { meta: key, sessionId: key, status: "succeeded" },
        result: `FINAL:${key}`,
      });
      const content = readFileSync(completed, "utf8");
      expect(content).toContain(`PRIVATE:${key}`);
      expect(content).not.toContain(`PRIVATE:${other}`);
    }
  });

  it("advances past dangling filename symlinks without following or replacing them", () => {
    const first = resolveSessionFilePath(dir, undefined, FIXED_DATE);
    mkdirSync(join(dir, "_sessions"));
    const target = join(dir, "missing-target");
    symlinkSync(target, first);
    expect(existsSync(first)).toBe(false);
    const second = createSessionFile(dir, undefined, FIXED_DATE, makeFrontmatter({ meta: "safe" }));
    expect(second).toBe(first.replace(/\.running\.md$/, "-2.running.md"));
    expect(readlinkSync(first)).toBe(target);
    expect(existsSync(target)).toBe(false);
    expect(readCompletion(second).frontmatter.meta).toBe("safe");
  });

  it("reports a regular file blocking the session directory without collision retry", () => {
    writeFileSync(join(dir, "_sessions"), "blocking file");
    const claim = vi.mocked(writeFileSync);
    claim.mockClear();
    expect(() => createSessionFile(dir, undefined, FIXED_DATE, makeFrontmatter())).toThrow(
      expect.objectContaining({ code: "EEXIST" }),
    );
    expect(claim).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, "_sessions"), "utf8")).toBe("blocking file");
  });

  it("propagates non-collision write errors instead of retrying or claiming success", () => {
    const denied = Object.assign(new Error("write denied"), { code: "EACCES" });
    vi.mocked(writeFileSync).mockImplementationOnce(() => {
      throw denied;
    });
    expect(() => createSessionFile(dir, undefined, FIXED_DATE, makeFrontmatter())).toThrow(denied);
    expect(existsSync(resolveSessionFilePath(dir, undefined, FIXED_DATE))).toBe(false);
  });

  it("writes a running header and completes to succeeded with a result", () => {
    writeInitialSessionFile(sessionFilePath, makeFrontmatter({ pid: 4242, cwd: "/proj" }));
    expect(existsSync(sessionFilePath)).toBe(true);

    appendTranscript(sessionFilePath, "[init] session abc\n");
    appendTranscript(sessionFilePath, "some assistant text\n");

    // A record written before the `.running.md` convention keeps its name.
    expect(
      applyCompletion(sessionFilePath, {
        status: "succeeded",
        endedAt: "2026-07-01T09:41:20.000Z",
        exitReason: "completed",
        sessionId: "abc",
        result: "All done.",
      }),
    ).toBe(sessionFilePath);

    const completion = readCompletion(sessionFilePath);
    expect(completion.frontmatter.status).toBe("succeeded");
    expect(completion.frontmatter.agent).toBe("claude");
    expect(completion.frontmatter.sessionId).toBe("abc");
    expect(completion.frontmatter.endedAt).toBe("2026-07-01T09:41:20.000Z");
    expect(completion.frontmatter.pid).toBe(4242);
    expect(completion.frontmatter.cwd).toBe("/proj");
    expect(completion.result).toBe("All done.");
  });

  it("reconciles a dead running process without waiting for another run", () => {
    writeInitialSessionFile(
      sessionFilePath,
      makeFrontmatter({ pid: DEAD_PID, sessionId: "requested-resume-id" }),
    );

    const completion = reconcileSessionFile(sessionFilePath, MACHINE_ID, FIXED_DATE);

    expect(completion.frontmatter.sessionId).toBe("requested-resume-id");
    expect(readCompletion(sessionFilePath).frontmatter.sessionId).toBe("requested-resume-id");
    expect(completion.frontmatter.status).toBe("failed");
    expect(completion.frontmatter.endedAt).toBe(FIXED_DATE.toISOString());
    expect(completion.frontmatter.exitReason).toBe("terminated");
  });

  it.skipIf(process.platform !== "linux")(
    "detects pid reuse when Linux process start time differs",
    () => {
      const currentStartTime = readPidStartTime(process.pid);
      if (currentStartTime === null) throw new Error("Missing Linux process start time.");
      writeInitialSessionFile(
        sessionFilePath,
        makeFrontmatter({ pid: process.pid, pidStartTime: `${currentStartTime}-other` }),
      );

      expect(reconcileSessionFile(sessionFilePath, MACHINE_ID).frontmatter.status).toBe("failed");
    },
  );

  it("leaves the run of a live process that it may not signal untouched", () => {
    writeInitialSessionFile(
      sessionFilePath,
      makeFrontmatter({ pid: process.pid, pidStartTime: readPidStartTime(process.pid) }),
    );
    const before = readFileSync(sessionFilePath, "utf8");
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("probe denied"), { code: "EPERM" });
    });
    expect(reconcileSessionFile(sessionFilePath, MACHINE_ID).frontmatter.status).toBe("running");
    expect(readFileSync(sessionFilePath, "utf8")).toBe(before);
  });

  it.skipIf(process.platform !== "linux")(
    "leaves a run untouched when its current start time is unreadable",
    () => {
      writeInitialSessionFile(
        sessionFilePath,
        makeFrontmatter({ pid: process.pid, pidStartTime: "different-start" }),
      );
      const before = readFileSync(sessionFilePath, "utf8");
      const original = vi.mocked(readFileSync).getMockImplementation();
      if (!original) throw new Error("Missing filesystem implementation.");
      vi.mocked(readFileSync)
        .mockImplementationOnce(original)
        .mockImplementationOnce(() => {
          throw new Error("unreadable stat");
        });
      expect(reconcileSessionFile(sessionFilePath, MACHINE_ID).frontmatter.status).toBe("running");
      expect(readFileSync(sessionFilePath, "utf8")).toBe(before);
    },
  );

  it("distinguishes an absent result from an empty result block", () => {
    writeInitialSessionFile(sessionFilePath, makeFrontmatter());
    expect(readCompletion(sessionFilePath).result).toBeUndefined();
    appendTranscript(sessionFilePath, `${RESULT_MARKER}\n`);
    expect(readCompletion(sessionFilePath).result).toBe("");
  });

  it("parses the last marker even while running; callers decide terminal visibility", () => {
    writeInitialSessionFile(sessionFilePath, makeFrontmatter({ pid: process.pid }));
    appendTranscript(sessionFilePath, `${RESULT_MARKER}\nearlier${RESULT_MARKER}\nlatest echo\n`);
    expect(readCompletion(sessionFilePath)).toMatchObject({
      frontmatter: { status: "running" },
      result: "latest echo",
    });
    applyCompletion(sessionFilePath, {
      status: "failed",
      exitReason: "error",
      endedAt: FIXED_DATE.toISOString(),
      sessionId: null,
      result: "authoritative failure",
    });
    expect(readCompletion(sessionFilePath).result).toBe("authoritative failure");
  });

  it("reads the terminal result even when the transcript echoes the result marker", () => {
    writeInitialSessionFile(
      sessionFilePath,
      makeFrontmatter({
        protocol: "aad",
        command: "alignfirst code new --protocol aad --ticket 29 --message go",
      }),
    );
    // The agent echoes a whole session file into the transcript, spurious marker and all.
    appendTranscript(sessionFilePath, "here is a session file:\n---- Result ----\nold junk\n");
    applyCompletion(sessionFilePath, {
      status: "succeeded",
      endedAt: "2026-07-01T09:41:20.000Z",
      exitReason: "completed",
      sessionId: "abc",
      result: "the real result",
    });
    expect(readCompletion(sessionFilePath).result).toBe("the real result");
  });
});

describe("listSessionRecords", () => {
  let dir: string;
  let plansDir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alignfirst-records-"));
    plansDir = join(dir, ".plans");
    mkdirSync(plansDir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function seedRecord(
    subdir: string,
    name: string,
    frontmatter: SessionFrontmatter,
    sessionsDir: string = plansDir,
  ): string {
    const path = join(sessionsDir, subdir, name);
    writeInitialSessionFile(path, frontmatter);
    return path;
  }

  function listRecords() {
    return listSessionRecords(plansDir, MACHINE_ID);
  }

  it("lists records from the root and ticket _sessions directories", () => {
    const rootPath = seedRecord("_sessions", "a.md", makeFrontmatter({ status: "succeeded" }));
    const ticketPath = seedRecord(
      join("29", "_sessions"),
      "b.md",
      makeFrontmatter({ status: "failed" }),
    );
    const records = listRecords();
    expect(records.map((r) => r.path).sort()).toEqual([rootPath, ticketPath].sort());
  });

  it("reads a separate sessions tree on its own, archives excluded", () => {
    const sessionsDir = join(dir, "companion", ".plans");
    const rootPath = seedRecord("_sessions", "a.md", makeFrontmatter(), sessionsDir);
    const ticketPath = seedRecord(join("29", "_sessions"), "b.md", makeFrontmatter(), sessionsDir);
    seedRecord(join("_archives", "30", "_sessions"), "archived.md", makeFrontmatter(), sessionsDir);
    seedRecord(join("31", "_sessions"), "project.md", makeFrontmatter());

    const records = listSessionRecords(sessionsDir, MACHINE_ID);
    expect(records.map((r) => r.path).sort()).toEqual([rootPath, ticketPath].sort());
  });

  it("skips non-md files and files without a frontmatter block", () => {
    seedRecord("_sessions", "good.md", makeFrontmatter({ status: "succeeded" }));
    writeFileSync(join(plansDir, "_sessions", "junk.md"), "no frontmatter here");
    writeFileSync(join(plansDir, "_sessions", "notes.txt"), "---\nstatus: running\n---\n");
    const records = listRecords();
    expect(records).toHaveLength(1);
    expect(records[0].frontmatter.status).toBe("succeeded");
  });

  it("seals a running record whose pid is dead", () => {
    const path = seedRecord("_sessions", "stale.md", makeFrontmatter({ pid: DEAD_PID }));
    const records = listRecords();
    expect(records[0].frontmatter.status).toBe("failed");
    expect(records[0].frontmatter.exitReason).toBe("terminated");
    const sealed = readCompletion(path);
    expect(sealed.frontmatter.status).toBe("failed");
    expect(sealed.frontmatter.exitReason).toBe("terminated");
    expect(sealed.frontmatter.agent).toBe("claude");
  });

  it("leaves a running record with no pid untouched", () => {
    const path = seedRecord("_sessions", "no-pid.md", makeFrontmatter());
    const before = readFileSync(path, "utf8");
    expect(listRecords()[0].frontmatter.status).toBe("running");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it.each(["another-machine", null])(
    "leaves a dead running record with machine identity %j untouched",
    (machineId) => {
      const path = seedRecord(
        "_sessions",
        "foreign.md",
        makeFrontmatter({ pid: DEAD_PID, machineId }),
      );
      const before = readFileSync(path, "utf8");
      expect(listRecords()[0].frontmatter.status).toBe("running");
      expect(readFileSync(path, "utf8")).toBe(before);
    },
  );

  it("leaves a running record with a live pid and no start time untouched", () => {
    const path = seedRecord("_sessions", "live.md", makeFrontmatter({ pid: process.pid }));
    const records = listRecords();
    expect(records[0].frontmatter.status).toBe("running");
    expect(readCompletion(path).frontmatter.status).toBe("running");
  });
});

describe("findNewestSessionFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alignfirst-newest-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeRun(path: string): void {
    writeFileSync(path, serializeFrontmatter(makeFrontmatter()));
  }

  it("orders same-second runs by their numeric suffix", () => {
    for (const name of ["20260829-115529.md", "20260829-115529-10.md", "20260829-115529-9.md"])
      writeRun(join(dir, name));
    writeRun(join(dir, "20260829-115528-99.running.md"));
    expect(findNewestSessionFile([dir], "agent")).toBe(join(dir, "20260829-115529-10.md"));
  });

  it("compares the runs across several directories", () => {
    const current = join(dir, "_sessions");
    const legacy = join(dir, "_aligndev");
    mkdirSync(current);
    mkdirSync(legacy);
    writeRun(join(current, "20260829-115528.md"));
    writeRun(join(legacy, "20260829-115529.md"));
    expect(findNewestSessionFile([current, legacy], "agent")).toBe(
      join(legacy, "20260829-115529.md"),
    );
  });

  it("names an assistant run outside the newest-run pattern of older releases", () => {
    const path = createSessionFile(
      dir,
      undefined,
      FIXED_DATE,
      makeFrontmatter({ role: "assistant" }),
    );
    expect(basename(path)).not.toMatch(/^\d{8}-\d{6}(?:-\d+)?(?:\.running)?\.md$/);
    expect(findNewestSessionFile([join(dir, "_sessions")], "assistant")).toBe(path);
    expect(findNewestSessionFile([join(dir, "_sessions")], "agent")).toBeUndefined();
  });

  it("finds nothing in an empty or missing directory", () => {
    expect(findNewestSessionFile([dir], "agent")).toBeUndefined();
    expect(findNewestSessionFile([join(dir, "missing")], "agent")).toBeUndefined();
  });
});
