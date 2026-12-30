import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createQuotaReader } from "../../src/code/quota.js";
import { formatAgyQuota } from "../../src/harness/agy/agy-quota.js";
import { parseClaudeQuota } from "../../src/harness/claude/claude-quota.js";
import { formatCodexQuota } from "../../src/harness/codex/codex-quota.js";
import type { QuotaProcessAdapter } from "../../src/harness/quota-reader.js";

const roots: string[] = [];
const servers: FixtureServer[] = [];
const context = { cwd: process.cwd(), env: {} };
// The output of Claude Code 2.1, checked on 2026-12-27.
const CLAUDE_USAGE = `You are currently using your subscription to power your Claude Code usage

Current session: 12% used · 8m of 5h · resets Dec 27, 1:40pm (Europe/Paris)
Current week (all models): 34% used · day 3 of 7 · resets Dec 31, 8pm (Europe/Paris)
Current week (Fable): 5% used · resets Dec 31, 8pm (Europe/Paris)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 1239 requests · 52 sessions
  42%  Start fresh when you switch tasks · run /clear
`;
const protocolScript = `
  const lines = require("node:readline").createInterface({ input: process.stdin });
  let step = 0;
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (step === 0 && message.method === "initialize" && message.id === 0) {
      step = 1;
      console.log(JSON.stringify({ id: 0, result: {} }));
    } else if (step === 1 && message.method === "initialized") {
      step = 2;
    } else if (step === 2 && message.method === "account/rateLimits/read" && message.id === 1) {
      step = 3;
      console.log(JSON.stringify(RESPONSE));
    } else process.exit(7);
  });
`;
const validResponse = {
  id: 1,
  result: { rateLimits: { primary: { usedPercent: 15, windowDurationMins: 300 } } },
};

afterEach(async () => {
  // Also discharge ownership when an assertion or fixture unexpectedly fails.
  for (const server of servers.splice(0)) {
    const child = server.child;
    if (child === undefined || server.closed) continue;
    await new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.kill("SIGKILL");
    });
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Claude quota", () => {
  it("copies the finalized environment before translating privacy settings", async () => {
    const execute = vi.fn(async () => ({
      stdout: JSON.stringify({ subtype: "success", result: "Current session: 25% used" }),
    }));
    const env = { KEEP: "yes", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const reader = createQuotaReader({
      execute,
      spawn: () => {
        throw new Error("unexpected spawn");
      },
    });
    await expect(reader("claude", { cwd: "/project", env })).resolves.toMatchObject({
      limits: [{ label: "Current session", usedPercent: 25 }],
    });
    expect(env).toEqual({ KEEP: "yes", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
    expect(execute).toHaveBeenCalledWith(
      "claude",
      ["-p", "/usage", "--tools", "", "--output-format", "json", "--no-session-persistence"],
      expect.objectContaining({
        cwd: "/project",
        env: {
          KEEP: "yes",
          DISABLE_TELEMETRY: "1",
          DISABLE_ERROR_REPORTING: "1",
          DISABLE_FEEDBACK_COMMAND: "1",
          DISABLE_BUG_COMMAND: "1",
          CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
        },
        timeout: 30_000,
      }),
    );
  });

  it("extracts only limits from the native zero-turn usage report", () => {
    const { text, limits } = parseClaudeQuota(
      JSON.stringify({
        subtype: "success",
        is_error: false,
        num_turns: 0,
        total_cost_usd: 0,
        result: CLAUDE_USAGE,
      }),
    );
    expect(limits).toEqual([
      {
        label: "Current session",
        usedPercent: 12,
        resets: "Dec 27, 1:40pm (Europe/Paris)",
      },
      {
        label: "Current week (all models)",
        usedPercent: 34,
        resets: "Dec 31, 8pm (Europe/Paris)",
      },
      { label: "Current week (Fable)", usedPercent: 5, resets: "Dec 31, 8pm (Europe/Paris)" },
    ]);
    for (const line of CLAUDE_USAGE.split("\n").slice(2, 5)) expect(text).toContain(line);
    for (const data of ["contributing", "1239", "42%"]) expect(text).not.toContain(data);
  });

  it.each([
    "nope",
    JSON.stringify({ subtype: "error", is_error: true, result: "fixture-secret" }),
    JSON.stringify({ subtype: "success", result: "No limits" }),
  ])("rejects malformed, failed and limit-free responses: %s", (input) => {
    expect(() => parseClaudeQuota(input)).toThrow(Error);
  });

  it.each([
    [`printf '%s\\n' '{"subtype":"success","result":"Current session: 25% used"}'`, 25],
    ["printf fixture-secret >&2\nexit 2", undefined],
    ["head -c 1048577 /dev/zero", undefined],
  ])(
    "runs the default Claude executable only inside a disposable fixture",
    async (script, expected) => {
      const root = makeRoot();
      writeFileSync(join(root, "claude"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      const result = createQuotaReader()("claude", { cwd: root, env: fixtureEnv(root) });
      if (expected !== undefined)
        await expect(result).resolves.toMatchObject({ limits: [{ usedPercent: expected }] });
      else {
        await expect(result).rejects.toThrow(Error);
        await expect(result).rejects.not.toThrow("fixture-secret");
      }
    },
  );

  it("awaits the cleanup of a TERM-resistant default Claude executable after a failure", async () => {
    const root = makeRoot();
    const pidFile = join(root, "pid");
    // The oversized output fails the request only once TERM is ignored.
    writeFileSync(
      join(root, "claude"),
      `#!/bin/sh
trap '' TERM
printf '%s' "$$" > '${pidFile}'
head -c 1048577 /dev/zero
exec sleep 30
`,
      { mode: 0o755 },
    );
    await expect(
      createQuotaReader()("claude", { cwd: root, env: fixtureEnv(root) }),
    ).rejects.toThrow(Error);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe("Codex quota process", () => {
  it("initializes app-server, requests limits, closes pipes and releases its exit guard", async () => {
    const before = process.listenerCount("exit");
    const server = nodeProcessAdapter(
      protocolScript.replace("RESPONSE", JSON.stringify(validResponse)),
    );
    await expect(createQuotaReader(server.adapter)("codex", context)).resolves.toMatchObject({
      limits: [{ usedPercent: 15 }],
    });
    expect(server.request).toEqual({ file: "codex", args: ["app-server"], options: context });
    expect(server.closed).toBe(true);
    expect(server.child?.stdin.writableEnded).toBe(true);
    expect(process.listenerCount("exit")).toBe(before);
  });

  it.each([
    protocolScript.replace(
      "RESPONSE",
      JSON.stringify({ id: 1, error: { message: "fixture-secret" } }),
    ),
    'process.stderr.write("fixture-secret\\n"); process.exit(7);',
    'console.log("not json fixture-secret"); setInterval(() => {}, 1000);',
    "console.log(JSON.stringify({ id: 0, error: {} })); setInterval(() => {}, 1000);",
    'process.stdout.write("x".repeat(1_048_577)); setInterval(() => {}, 1000);',
  ])("cleans up failed native exchanges without exposing output: %#", async (script) => {
    const before = process.listenerCount("exit");
    const server = nodeProcessAdapter(script);
    const result = createQuotaReader(server.adapter)("codex", context);
    await expect(result).rejects.toThrow(Error);
    await expect(result).rejects.not.toThrow("fixture-secret");
    expect(server.closed).toBe(true);
    expect(process.listenerCount("exit")).toBe(before);
  });

  it("awaits timeout cleanup", async () => {
    const server = nodeProcessAdapter("setInterval(() => {}, 1000);");
    await expect(createQuotaReader(server.adapter, 30)("codex", context)).rejects.toThrow(Error);
    expect(server.closed).toBe(true);
  });

  it("escalates a successful but TERM-resistant server to KILL before returning", async () => {
    const server = nodeProcessAdapter(
      'process.on("SIGTERM", () => {});\n' +
        protocolScript.replace("RESPONSE", JSON.stringify(validResponse)) +
        "\nsetInterval(() => {}, 1000);",
    );
    await expect(createQuotaReader(server.adapter)("codex", context)).resolves.toMatchObject({
      limits: [{ usedPercent: 15 }],
    });
    expect(server.closed).toBe(true);
    expect(server.child?.signalCode).toBe("SIGKILL");
  });

  it("handles broken stdin without an uncaught error and awaits cleanup", async () => {
    const server = nodeProcessAdapter("setInterval(() => {}, 1000);", true);
    await expect(createQuotaReader(server.adapter)("codex", context)).rejects.toThrow(Error);
    expect(server.closed).toBe(true);
  });

  it("reports a missing codex without reading real configuration", async () => {
    const root = makeRoot();
    await expect(
      createQuotaReader()("codex", { cwd: root, env: { HOME: root, PATH: root } }),
    ).rejects.toThrow(Error);
  });
});

describe("Codex quota buckets", () => {
  it("prefers the named codex bucket, including a weekly-only primary", () => {
    expect(
      formatCodexQuota(
        {
          rateLimits: { primary: { usedPercent: 99 } },
          rateLimitsByLimitId: {
            codex: {
              limitId: "codex",
              primary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 100 },
            },
            spark: { limitId: "spark", primary: { usedPercent: 88 } },
          },
        },
        (timestamp) => `time-${timestamp}`,
      ).limits,
    ).toEqual([{ label: "1 week", usedPercent: 7, resets: "time-100" }]);
  });

  it.each([undefined, null, "codex"])(
    "accepts legacy Codex identity %s and unknown metadata",
    (limitId) => {
      expect(() =>
        formatCodexQuota({ rateLimits: { limitId, primary: { usedPercent: 50 } } }),
      ).not.toThrow();
    },
  );

  it.each([
    { rateLimits: { limitId: "spark", primary: { usedPercent: 10 } } },
    { rateLimitsByLimitId: { codex: { limitId: "spark", primary: { usedPercent: 10 } } } },
  ])("rejects contradictory non-Codex identities", (response) => {
    expect(() => formatCodexQuota(response)).toThrow(Error);
  });

  it.each([null, { primary: { usedPercent: -1 } }])(
    "does not fall back from a present malformed authoritative snapshot",
    (codex) => {
      expect(() =>
        formatCodexQuota({
          rateLimits: { primary: { usedPercent: 10 } },
          rateLimitsByLimitId: { codex },
        }),
      ).toThrow(Error);
    },
  );

  it.each([
    { usedPercent: Number.NaN },
    { usedPercent: 101 },
    { usedPercent: "50" },
    { usedPercent: 10, windowDurationMins: 0 },
    { usedPercent: 10, resetsAt: -1 },
    { usedPercent: 10, resetsAt: 8_640_000_000_001 },
    { usedPercent: 10, resetsAt: "100" },
  ])("discards malformed windows but preserves valid remaining windows: %j", (primary) => {
    expect(() => formatCodexQuota({ rateLimits: { primary } })).toThrow(Error);
    expect(() =>
      formatCodexQuota({
        rateLimits: { primary, secondary: { usedPercent: 0, windowDurationMins: 1440 } },
      }),
    ).not.toThrow();
  });

  it("labels a duration-less window by its slot when an earlier window is discarded", () => {
    const { limits } = formatCodexQuota({
      rateLimits: { primary: { usedPercent: 101 }, secondary: { usedPercent: 5 } },
    });
    expect(limits).toEqual([{ label: "Secondary window", usedPercent: 5 }]);
  });

  it("retains null/absent duration and reset, accepts the full valid percentage range", () => {
    const { text, limits } = formatCodexQuota(
      {
        rateLimits: {
          primary: { usedPercent: 0, windowDurationMins: null, resetsAt: null },
          secondary: { usedPercent: 100, resetsAt: 0 },
        },
      },
      (timestamp) => `time-${timestamp}`,
    );
    expect(limits).toEqual([
      { label: "Primary window", usedPercent: 0 },
      { label: "Secondary window", usedPercent: 100, resets: "time-0" },
    ]);
    expect(text).toMatch(/\b0%/);
    expect(text).toMatch(/\b100%.*time-0$/m);
  });

  it("accepts valid Date timestamp boundaries without throwing from Intl", () => {
    expect(() =>
      formatCodexQuota({
        rateLimits: { primary: { usedPercent: 1, resetsAt: 8_640_000_000_000 } },
      }),
    ).not.toThrow();
  });

  it.each([{}, { rateLimitsByLimitId: { spark: { primary: { usedPercent: 10 } } } }])(
    "rejects missing windows without discovering another bucket",
    (response) => {
      expect(() => formatCodexQuota(response)).toThrow(Error);
    },
  );
});

describe("Antigravity quota", () => {
  const WEEKLY_RESET = Date.UTC(2026, 11, 2, 7, 28, 6) / 1000;
  const FIVE_HOUR_RESET = Date.UTC(2026, 10, 25, 12, 28, 6) / 1000;

  it("reads the usage command of agy in its JSON output", async () => {
    const execute = vi.fn(async () => ({ stdout: JSON.stringify(agyUsage(groupA())) }));
    const reader = createQuotaReader({
      execute,
      spawn: () => {
        throw new Error("unexpected spawn");
      },
    });
    const env = { KEEP: "yes" };
    await expect(reader("agy", { cwd: "/project", env })).resolves.toMatchObject({
      limits: [{ label: "Model group A, 1 week" }, { label: "Model group A, 5 hours" }],
    });
    expect(execute).toHaveBeenCalledWith(
      "agy",
      ["-p", "/usage", "--output-format", "json"],
      expect.objectContaining({ cwd: "/project", env }),
    );
  });

  it("reports each valid bucket's used percentage, window and reset, per group", () => {
    const { text: output, limits } = formatAgyQuota(
      JSON.stringify(
        agyUsage(groupA(), {
          name: "Model group B",
          buckets: [
            { id: "b-weekly", window: "weekly", remaining_fraction: 0.75, reset_time: "soon" },
            { id: "b-bad", window: "daily", remaining_fraction: 1.5, reset_time: "soon" },
          ],
        }),
      ),
      (timestamp) => `time-${timestamp}`,
    );
    expect(output).toContain("Model group A");
    expect(output).toContain("Model group B");
    expect(output).toMatch(new RegExp(`^.*1 week: 0% used\\b.*time-${WEEKLY_RESET}$`, "m"));
    expect(output).toMatch(new RegExp(`^.*5 hours: 1% used\\b.*time-${FIVE_HOUR_RESET}$`, "m"));
    expect(output).toMatch(/^.*1 week: 25% used\b/m);
    expect(output).not.toMatch(/25% used.*time-/);
    expect(output).not.toContain("daily");
    expect(limits).toEqual([
      { label: "Model group A, 1 week", usedPercent: 0, resets: `time-${WEEKLY_RESET}` },
      { label: "Model group A, 5 hours", usedPercent: 1, resets: `time-${FIVE_HOUR_RESET}` },
      { label: "Model group B, 1 week", usedPercent: 25 },
    ]);
  });

  it.each([
    "nope",
    JSON.stringify(
      agyUsage({
        name: "Model group A",
        buckets: [{ id: "a-weekly", window: "weekly", remaining_fraction: -0.1 }],
      }),
    ),
  ])("fails without any valid bucket: %s", (stdout) => {
    expect(() => formatAgyQuota(stdout)).toThrow(Error);
  });
});

describe("Grok Build quota", () => {
  it("requests usage for the selected store and reports the native percentage and local reset", async () => {
    const { execute, reader } = grokQuota(
      JSON.stringify({
        status: "ok",
        plan: "Plus",
        period: "weekly",
        usedPercent: 5.375,
        resetsAt: "2026-12-17T15:26:15Z",
      }),
    );
    const env = { GROK_HOME: "/grok-quota" };
    const { text, limits } = await reader("grok", { cwd: "/project", env });
    expect(execute).toHaveBeenCalledExactlyOnceWith("grok", ["usage", "--json"], {
      cwd: "/project",
      env,
      timeout: 30_000,
      source: "Grok Build",
    });
    const localReset = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(Date.UTC(2026, 11, 17, 15, 26, 15));
    for (const data of ["Plus", "weekly", "5.375%", localReset]) expect(text).toContain(data);
    expect(limits).toEqual([{ label: "weekly", usedPercent: 5.375, resets: localReset }]);
  });

  it("accepts zero usage", async () => {
    const { reader } = grokQuota('{"status":"ok","usedPercent":0}');
    await expect(reader("grok", context)).resolves.toMatchObject({
      limits: [{ label: "Usage", usedPercent: 0 }],
    });
  });

  it.each([
    "malformed fixture-secret",
    '["fixture-secret"]',
    '{"status":"fixture-secret","usedPercent":8}',
    '{"status":"ok","message":"fixture-secret"}',
    '{"status":"ok","usedPercent":1e309,"message":"fixture-secret"}',
    '{"status":"ok","usedPercent":"8","message":"fixture-secret"}',
  ])("rejects invalid responses without exposing the native output: %#", async (stdout) => {
    const { reader } = grokQuota(stdout);
    const result = reader("grok", context);
    await expect(result).rejects.toThrow(Error);
    await expect(result).rejects.not.toThrow("fixture-secret");
  });

  function grokQuota(stdout: string) {
    const execute = vi.fn(async () => ({ stdout }));
    const reader = createQuotaReader({
      execute,
      spawn: () => {
        throw new Error("unexpected spawn");
      },
    });
    return { execute, reader };
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "alignfirst-quota-"));
  roots.push(root);
  return root;
}

// The fake comes first; the shell utilities stay reachable.
function fixtureEnv(root: string): NodeJS.ProcessEnv {
  return { HOME: root, PATH: `${root}:${process.env.PATH ?? ""}` };
}

function agyUsage(...groups: object[]): object {
  return { status: "SUCCESS", command: { name: "usage", data: { groups } } };
}

function groupA(): object {
  return {
    name: "Model group A",
    buckets: [
      {
        id: "a-weekly",
        window: "weekly",
        remaining_fraction: 0.998,
        reset_time: "2026-12-02T07:28:06Z",
      },
      {
        id: "a-5h",
        window: "5h",
        remaining_fraction: 0.993,
        reset_time: "2026-11-25T12:28:06Z",
      },
    ],
  };
}

interface FixtureServer {
  adapter: QuotaProcessAdapter;
  readonly request:
    | { file: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } }
    | undefined;
  readonly child: ChildProcessWithoutNullStreams | undefined;
  readonly closed: boolean;
}

function nodeProcessAdapter(script: string, brokenInput = false): FixtureServer {
  let request: FixtureServer["request"];
  let child: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  const server: FixtureServer = {
    adapter: {
      execute: async () => {
        throw new Error("unexpected execute");
      },
      spawn(file, args, options) {
        request = { file, args, options };
        child = spawn(process.execPath, ["-e", script], {
          ...options,
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.once("close", () => {
          closed = true;
        });
        if (brokenInput) child.stdin.destroy(new Error("fixture-secret"));
        return child;
      },
    },
    get request() {
      return request;
    },
    get child() {
      return child;
    },
    get closed() {
      return closed;
    },
  };
  servers.push(server);
  return server;
}
