import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
  UsageRecord,
} from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BackgroundInput,
  BackgroundResult,
  Parameters as BackgroundParameters,
} from "../src/background-tool.js";
import { registerJobs } from "../src/index.js";
import type { PiInvocation } from "../src/pi-process.js";
import type * as ProcessTree from "../src/process-tree.js";
import { OutputSchema, type Parameters, type SubagentResult } from "../src/run.js";
import { host as runtimeHost, jobFrom, waitFor as waitForRuntime } from "./host-fixture.js";

const fixture = fileURLToPath(new URL("./fixtures/pi.mjs", import.meta.url));
const fixtureInvocation = async (): Promise<PiInvocation> => ({
  command: process.execPath,
  args: [fixture],
});
const cleanups: (() => Promise<void>)[] = [];
const inspection = vi.hoisted(() => ({ denied: false }));

// Substitutes only the OS inspection failure; process launch and stop stay real.
vi.mock("../src/process-tree.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessTree>();
  return {
    ...actual,
    launchManaged(options: ProcessTree.LaunchOptions) {
      const managed = actual.launchManaged(options);
      const stop = managed.stop;
      managed.stop = async (deadline) => {
        if (inspection.denied) throw new Error("controlled inspection denied");
        return stop(deadline);
      };
      return managed;
    },
  };
});

afterEach(async () => {
  inspection.denied = false;
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  vi.unstubAllEnvs();
});

describe("registered public subagent tool", () => {
  it("scrubs session metadata and delivers literal task bytes through an envelope", async () => {
    const host = harness();
    for (const name of [
      "PI_SESSION_ID",
      "PI_SESSION_FILE",
      "PI_PROVIDER",
      "PI_MODEL",
      "PI_REASONING_LEVEL",
    ])
      vi.stubEnv(name, "stale-parent");
    vi.stubEnv("SUBAGENT_TEST_CREDENTIAL", "preserved-fixture-value");
    vi.stubEnv("PI_OFFLINE", "1");
    const task =
      "/skill:nonexistent\n/command $(touch SHOULD-NOT-EXIST); @file\n'\"\n日本語 😀  \n\t";
    const result = await host.tool.execute("literal", { task }, undefined, undefined, host.context);
    expect(result.isError).toBe(false);
    expect(result.details?.output).toBe(task);
    const captures = host.captures();
    expect(captures).toHaveLength(1);
    expect(captures[0].env).toEqual({
      PI_OFFLINE: "1",
      SUBAGENT_TEST_CREDENTIAL: "preserved-fixture-value",
    });
    expect(existsSync(join(host.cwd, "SHOULD-NOT-EXIST"))).toBe(false);
  });

  it.each([
    { failure: "startup error", task: "startup-error", invocation: fixtureInvocation },
    { failure: "signal", task: "signal", invocation: fixtureInvocation },
    { failure: "refused prompt", task: "refuse", invocation: fixtureInvocation },
    { failure: "prompt handled by an input hook", task: "handled", invocation: fixtureInvocation },
    {
      failure: "dialog during startup",
      task: "work",
      invocation: async () => ({ command: process.execPath, args: [fixture, "--startup-dialog"] }),
    },
    {
      failure: "missing executable",
      task: "work",
      invocation: async () => ({ command: "/absent/pi", args: [] }),
    },
    {
      failure: "stdin EPIPE",
      task: "x".repeat(8 * 1024 * 1024),
      invocation: async () => ({ command: process.execPath, args: [fixture, "--epipe"] }),
    },
  ])("reports a $failure as a failed result", async ({ task, invocation }) => {
    const host = harness({ invocation });
    const result = await host.tool.execute("failure", { task }, undefined, undefined, host.context);
    expect(result.isError).toBe(true);
    expect(result.details?.status).toBe("failed");
    expect(result.details?.error).toBeDefined();
  });

  it("launches the installed Pi CLI under the parent runtime, not the first node on PATH", async () => {
    const host = harness({});
    const pi = join(host.cwd, "installed-pi");
    const bin = join(host.cwd, "bin");
    mkdirSync(pi);
    mkdirSync(bin);
    writeFileSync(
      join(pi, "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent", bin: { pi: "cli.mjs" } }),
    );
    symlinkSync(fixture, join(pi, "cli.mjs"));
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 97\n", { mode: 0o755 });
    vi.stubEnv("PI_PACKAGE_DIR", pi);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const result = await host.tool.execute(
      "installed",
      { task: "probe" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.isError).toBe(false);
    expect(host.captures()[0].runtime).toBe(process.execPath);
  });

  it("ends a child whose usage write failed", async () => {
    const host = harness();
    host.failUsage();
    const result = await host.tool.execute(
      "usage",
      { task: "work" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.details?.status).toBe("succeeded");
  });

  it("reports an invalid execution cwd without launching work elsewhere", async () => {
    const host = harness();
    const result = await host.tool.execute(
      "cwd",
      { task: "work", cwd: "missing-directory" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.isError).toBe(true);
    expect(result.details).toMatchObject({
      status: "failed",
      cwd: join(host.cwd, "missing-directory"),
    });
    expect(host.captures()).toEqual([]);
  });

  it("records child usage per model through Pi, not in the tool result", async () => {
    const host = harness();
    const result = await host.tool.execute(
      "usage",
      { task: "work" },
      undefined,
      undefined,
      host.context,
    );
    expect(host.usages).toEqual([
      {
        kind: "subagent",
        provider: "fixture",
        model: "local",
        usage: expect.objectContaining({ totalTokens: 5 }),
        note: "default",
      },
    ]);
    expect(result.usage).toBeUndefined();
  });

  it.each([false, true])(
    "refuses a fifth child, background %s, while four are live",
    async (background) => {
      const host = harness();
      const pending = Array.from({ length: 4 }, (_, index) =>
        host.tool.execute(
          `busy-${index}`,
          { task: "wait", background: index < 2 },
          undefined,
          undefined,
          host.context,
        ),
      );
      await waitFor(() => host.captures().length === 4);
      await expect(
        host.tool.execute(
          "fifth",
          { task: "wait", background },
          undefined,
          undefined,
          host.context,
        ),
      ).rejects.toThrow();
      await host.emit("session_shutdown", {});
      await Promise.all(pending);
      expect(host.captures()).toHaveLength(4);
    },
  );

  it("counts a foreground child against the 32 records it joins when it pauses", async () => {
    const host = harness();
    for (let index = 0; index < 31; ++index) {
      const job = jobFrom(await host.call({ action: "start", command: "true" }));
      await host.call({ action: "wait", ids: [job.id] });
    }
    const pending = host.tool.execute(
      "foreground",
      { task: "wait" },
      undefined,
      undefined,
      host.context,
    );
    await waitFor(() => host.captures().length === 1);
    await expect(host.call({ action: "start", command: "true" })).rejects.toThrow();
    await host.emit("session_shutdown", {});
    await pending;
  });

  it("refuses launches while a lifecycle cleanup has failed", async () => {
    const host = harness();
    const pending = Array.from({ length: 4 }, (_, index) =>
      host.tool.execute(`busy-${index}`, { task: "wait" }, undefined, undefined, host.context),
    );
    await waitFor(() => host.captures().length === 4);
    inspection.denied = true;
    await expect(
      host.emit("session_tree", { oldLeafId: "old", newLeafId: "new" }),
    ).rejects.toThrow();
    await expect(
      host.tool.execute("fifth", { task: "fifth" }, undefined, undefined, host.context),
    ).rejects.toThrow();
    expect(host.captures()).toHaveLength(4);
    inspection.denied = false;
    await host.emit("session_shutdown", {});
    await Promise.all(pending);
  });

  it("keeps the slot of a child whose cleanup failed", async () => {
    const host = harness();
    const aborts = Array.from({ length: 4 }, () => new AbortController());
    const pending = aborts.map((abort, index) =>
      host.tool.execute(`busy-${index}`, { task: "wait" }, abort.signal, undefined, host.context),
    );
    await waitFor(() => host.captures().length === 4);
    inspection.denied = true;
    aborts[0].abort();
    expect((await pending[0]).details?.error).toContain("controlled inspection denied");
    inspection.denied = false;
    await expect(
      host.tool.execute("next", { task: "next" }, undefined, undefined, host.context),
    ).rejects.toThrow();
    await host.emit("session_shutdown", {});
    await Promise.all(pending);
  });

  it.each(["session_shutdown", "session_start", "session_tree"])(
    "stops foreground and background children on %s",
    async (event) => {
      const host = harness();
      const pending = host.tool.execute(
        "lifecycle",
        { task: "wait" },
        undefined,
        undefined,
        host.context,
      );
      await host.tool.execute(
        "background",
        { task: "wait background", background: true },
        undefined,
        undefined,
        host.context,
      );
      await waitFor(() => host.captures().length === 2);
      await host.emit(event, { oldLeafId: "old", newLeafId: "new" });
      expect((await pending).details?.status).toBe("cancelled");
      expect(host.captures().filter(({ pid }) => isAlive(pid))).toEqual([]);
      const next = host.tool.execute(
        "next",
        { task: "new owner" },
        undefined,
        undefined,
        host.context,
      );
      // Shutdown ends the runtime; a replacement accepts launches again.
      if (event === "session_shutdown") await expect(next).rejects.toThrow();
      else expect((await next).isError).toBe(false);
    },
  );

  it("does not cancel for a picker/pre-tree event or unchanged successful target", async () => {
    const host = harness();
    const abort = new AbortController();
    const pending = host.tool.execute(
      "picker",
      { task: "wait" },
      abort.signal,
      undefined,
      host.context,
    );
    await waitFor(() => host.captures().length === 1);
    await host.emit("session_before_tree", {});
    await host.emit("session_tree", { oldLeafId: "same", newLeafId: "same" });
    const next = await host.tool.execute(
      "still-current",
      { task: "works" },
      undefined,
      undefined,
      host.context,
    );
    expect(next.isError).toBe(false);
    abort.abort();
    expect((await pending).details?.status).toBe("cancelled");
  });

  it("does not let newly created host resources manufacture project-profile trust", async () => {
    const host = harness();
    host.context.isProjectTrusted = () => true;
    await host.emit("session_start", {});
    mkdirSync(join(host.cwd, ".pi", "agents"), { recursive: true });
    writeFileSync(join(host.cwd, ".pi", "settings.json"), "{}");
    writeFileSync(
      join(host.cwd, ".pi", "agents", "default.md"),
      "---\nname: default\ndescription: fixture\n---\nUnapproved prompt",
    );
    await expect(
      host.tool.execute(
        "trust",
        { task: "work", agentScope: "both" },
        undefined,
        undefined,
        host.context,
      ),
    ).rejects.toThrow();
    expect(host.captures()).toEqual([]);
  });

  it("checks owner generation after awaited launch preparation", async () => {
    let resolve!: (invocation: PiInvocation) => void;
    const deferred = new Promise<PiInvocation>((done) => {
      resolve = done;
    });
    let preparing = false;
    const host = harness({
      invocation: () => {
        preparing = true;
        return deferred;
      },
    });
    const pending = host.tool.execute(
      "late",
      { task: "must not launch" },
      undefined,
      undefined,
      host.context,
    );
    await waitFor(() => preparing);
    let retired = false;
    const shutdown = host.emit("session_shutdown", {}).then(() => {
      retired = true;
    });
    await new Promise((done) => setTimeout(done, 10));
    expect(retired).toBe(false);
    resolve({ command: process.execPath, args: [fixture] });
    await shutdown;
    const result = await pending;
    expect(result.details?.status).toBe("cancelled");
    expect(host.captures()).toEqual([]);
  });

  it("returns a background launch that fails before the child starts without a handle", async () => {
    const host = harness({ invocation: async () => ({ command: "/absent/pi", args: [] }) });
    const result = await host.tool.execute(
      "absent",
      { task: "work", background: true },
      undefined,
      undefined,
      host.context,
    );
    expect(result.details?.status).toBe("failed");
    expect(result.details?.id).toBeUndefined();
    expect(await host.call({ action: "list" })).toMatchObject({ jobs: [] });
  });

  it("leaves a started background child to its handle, whose stop cancels it without a notice", async () => {
    const host = harness();
    const abort = new AbortController();
    const started = await host.tool.execute(
      "background",
      { task: "wait", background: true },
      abort.signal,
      undefined,
      host.context,
    );
    expect(started.details?.status).toBe("running");
    const id = started.details?.id ?? "";
    abort.abort();
    expect(await host.call({ action: "wait", ids: [id], timeoutSeconds: 1 })).toMatchObject({
      timedOut: true,
      running: [{ id, kind: "subagent", status: "running" }],
    });
    expect(jobFrom(await host.call({ action: "stop", id })).status).toBe("cancelled");
    expect(host.messages).toEqual([]);
  });

  it("keeps a foreground child out of the job list and of a wait without ids", async () => {
    const host = harness();
    const abort = new AbortController();
    const pending = host.tool.execute(
      "foreground",
      { task: "wait" },
      abort.signal,
      undefined,
      host.context,
    );
    await waitFor(() => host.captures().length === 1);
    expect(await host.call({ action: "list" })).toMatchObject({ jobs: [] });
    expect(await host.call({ action: "wait", timeoutSeconds: 1 })).toMatchObject({
      jobs: [],
      timedOut: false,
    });
    abort.abort();
    await pending;
  });

  it("keeps a child alive while its job runs, then returns the answer of its wake run", async () => {
    const host = harness();
    const result = await host.tool.execute(
      "hold",
      { task: "hold 1" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.details).toMatchObject({
      status: "succeeded",
      output: "hold 1 #1",
      usage: { totalTokens: 10 },
    });
    expect(host.captures()[0].prompts).toHaveLength(2);
  });

  it("cancels a dialog of the child", async () => {
    const host = harness();
    const result = await host.tool.execute(
      "dialog",
      { task: "dialog" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.isError).toBe(false);
    expect(host.captures()[0].replies).toEqual([
      { type: "extension_ui_response", id: "dialog", cancelled: true },
    ]);
  });

  it("returns a foreground child paused after ten wake turns as a job that keeps its slot", async () => {
    const host = harness();
    const result = await host.tool.execute(
      "pause",
      { task: "hold 11" },
      undefined,
      undefined,
      host.context,
    );
    expect(result.details).toMatchObject({ status: "paused", output: "hold 11 #10" });
    const id = result.details?.id;
    expect(await host.call({ action: "list" })).toMatchObject({ jobs: [{ id, status: "paused" }] });
    for (const index of [1, 2, 3]) {
      await host.tool.execute(
        `busy-${index}`,
        { task: "wait", background: true },
        undefined,
        undefined,
        host.context,
      );
    }
    await expect(
      host.tool.execute(
        "refused",
        { task: "wait", background: true },
        undefined,
        undefined,
        host.context,
      ),
    ).rejects.toThrow();
  });

  it("continues a paused child until it ends with a completion notice", async () => {
    const host = harness();
    const paused = await host.tool.execute(
      "pause",
      { task: "hold 11" },
      undefined,
      undefined,
      host.context,
    );
    const id = paused.details?.id ?? "";
    expect(jobFrom(await host.call({ action: "continue", id })).status).toBe("running");
    await waitFor(() => host.messages.length === 1);
    expect(await host.call({ action: "output", id })).toMatchObject({
      job: { status: "succeeded" },
      output: "hold 11 #11",
    });
  });

  it("reports the pause of a background child once to a wait without ids", async () => {
    const host = harness();
    // A parent in the middle of a run holds the notice.
    host.context.isIdle = () => false;
    const started = await host.tool.execute(
      "pause",
      { task: "hold 11", background: true },
      undefined,
      undefined,
      host.context,
    );
    const id = started.details?.id;
    expect(await host.call({ action: "wait" })).toMatchObject({ jobs: [{ id, status: "paused" }] });
    expect(await host.call({ action: "wait", timeoutSeconds: 1 })).toMatchObject({
      jobs: [],
      timedOut: false,
    });
    expect(host.messages).toEqual([]);
  });

  it("resumes a steered paused child, which then ends like a running one", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host);
    const steered = jobFrom(await host.call({ action: "steer", id, message: "Look again." }));
    expect(steered.status).toBe("running");
    expect(host.captures()[0].prompts.at(-1)).toMatchObject({
      type: "prompt",
      streamingBehavior: "steer",
      message: expect.stringContaining("Look again."),
    });
    expect(await host.call({ action: "wait", ids: [id] })).toMatchObject({
      jobs: [{ id, status: "succeeded" }],
    });
    expect(await host.call({ action: "output", id })).toMatchObject({ output: "hold 11 #11" });
  });

  it("keeps a steered child paused when its second pause arrives with Pi's reply", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host, "hold 12");
    const steered = jobFrom(await host.call({ action: "steer", id, message: "Look again." }));
    expect(steered.status).toBe("paused");
    expect(await host.call({ action: "wait", ids: [id], timeoutSeconds: 2 })).toMatchObject({
      jobs: [{ id, status: "paused" }],
      timedOut: false,
    });
  });

  it("ends the call of a steer that the caller interrupts before Pi replies", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host);
    const abort = new AbortController();
    const steering = host.call({ action: "steer", id, message: "withhold" }, abort.signal);
    await waitFor(() => host.captures()[0].prompts.length === 12);
    abort.abort();
    await expect(steering).rejects.toThrow("Steer interrupted");
    expect(jobFrom(await host.call({ action: "status", id })).status).toBe("paused");
  });

  it("does not send a steer when the signal is already aborted", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host, "hold 12");
    const promptCount = host.captures()[0].prompts.length;
    await expect(
      host.call({ action: "steer", id, message: "Cancelled steer." }, AbortSignal.abort()),
    ).rejects.toThrow();
    // Wait for a subsequent reply so the capture includes every command sent before it.
    await host.call({ action: "steer", id, message: "Accepted steer." });
    expect(host.captures()[0].prompts.slice(promptCount)).toEqual([
      expect.objectContaining({ message: expect.stringContaining("Accepted steer.") }),
    ]);
  });

  it("reports a failed cleanup to one wait only", async () => {
    const host = harness();
    host.context.isIdle = () => false;
    const job = jobFrom(await host.call({ action: "start", command: "sleep 30" }));
    inspection.denied = true;
    await expect(host.call({ action: "stop", id: job.id })).rejects.toThrow();
    expect(await host.call({ action: "wait" })).toMatchObject({
      jobs: [{ id: job.id, error: expect.stringContaining("controlled inspection denied") }],
    });
    expect(await host.call({ action: "wait", timeoutSeconds: 1 })).toMatchObject({
      jobs: [],
      timedOut: false,
    });
    inspection.denied = false;
  });

  it("refuses a steer that Pi refused, leaving the child paused", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host);
    await expect(host.call({ action: "steer", id, message: "refuse" })).rejects.toThrow();
    expect(jobFrom(await host.call({ action: "status", id })).status).toBe("paused");
    expect(isAlive(host.captures()[0].pid)).toBe(true);
  });

  it("reports a paused job to a wait resolved in the same tick as its continue", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host);
    const waited = host.call({ action: "wait", ids: [id] });
    const continued = host.call({ action: "continue", id });
    expect(await waited).toMatchObject({ jobs: [{ id, status: "paused" }] });
    await continued;
  });

  it("returns the latest answer of a running child after its first run and a steered turn", async () => {
    const host = harness();
    const started = await host.tool.execute(
      "keep",
      { task: "keep", background: true },
      undefined,
      undefined,
      host.context,
    );
    const id = started.details?.id ?? "";
    const output = async () => {
      const result = await host.call({ action: "output", id });
      return "output" in result ? result.output : undefined;
    };
    await waitFor(async () => (await output()) === "keep");
    await host.call({ action: "steer", id, message: "Look again." });
    await waitFor(async () => (await output()) === "keep #1");
    expect(jobFrom(await host.call({ action: "status", id })).status).toBe("running");
  });

  it("stops a paused child that is cleared", async () => {
    const host = harness();
    const id = await pausedBackgroundChild(host);
    await host.call({ action: "clear", id });
    expect(isAlive(host.captures()[0].pid)).toBe(false);
    expect(await host.call({ action: "list" })).toMatchObject({ jobs: [] });
  });

  it("appends the usage of a background child once, when it ends", async () => {
    const host = harness();
    const started = await host.tool.execute(
      "usage",
      { task: "gate", background: true },
      undefined,
      undefined,
      host.context,
    );
    expect(host.usages).toEqual([]);
    writeFileSync(join(host.cwd, "release"), "go");
    await host.call({ action: "wait", ids: [started.details?.id ?? ""] });
    expect(host.usages).toMatchObject([{ kind: "subagent", note: "default" }]);
  });
});

describe("background subagent in the Pi runtime", () => {
  it.each(["shell", "terminal subagent"])("refuses to steer a %s job", async (kind) => {
    const h = await runtimeHost({
      jobs: { invocation: fixtureInvocation },
      tools: ["background", "subagent"],
    });
    try {
      let id: string;
      if (kind === "shell") {
        id = jobFrom(await h.call({ action: "start", command: "sleep 30" })).id;
      } else {
        const started = await h.execute("subagent", { task: "work", background: true });
        id = Value.Check(OutputSchema, started.structuredContent)
          ? (started.structuredContent.id ?? "")
          : "";
        await h.call({ action: "wait", ids: [id] });
      }
      await expect(h.call({ action: "steer", id, message: "Look again." })).rejects.toThrow();
    } finally {
      await h.close();
    }
  });

  it("returns a running handle, then one completion turn, then its answer through output", async () => {
    const h = await runtimeHost({
      jobs: { invocation: fixtureInvocation },
      tools: ["background", "subagent"],
    });
    try {
      const started = await h.execute("subagent", { task: "gate answer", background: true });
      if (!Value.Check(OutputSchema, started.structuredContent))
        throw new Error("Output schema mismatch.");
      const id = started.structuredContent.id ?? "";
      expect(started.structuredContent.status).toBe("running");
      expect(jobFrom(await h.call({ action: "status", id })).status).toBe("running");
      writeFileSync(join(h.cwd, "release"), "go");
      await waitForRuntime(() => h.requests.length === 1);
      await h.runtime.session.waitForIdle();
      expect(h.requests).toHaveLength(1);
      expect(await h.call({ action: "output", id })).toMatchObject({
        job: { status: "succeeded" },
        output: "gate answer",
      });
    } finally {
      await h.close();
    }
  });
});

interface Capture {
  pid: number;
  runtime: string;
  input: string;
  prompts: Record<string, unknown>[];
  replies: Record<string, unknown>[];
  env: Record<string, string>;
}

// Starts a background child that pauses, and collects its pause.
async function pausedBackgroundChild(
  host: ReturnType<typeof harness>,
  task = "hold 11",
): Promise<string> {
  host.context.isIdle = () => false;
  const started = await host.tool.execute(
    "pause",
    { task, background: true },
    undefined,
    undefined,
    host.context,
  );
  const id = started.details?.id ?? "";
  await host.call({ action: "wait", ids: [id] });
  return id;
}

// Without an invocation, the extension resolves the installed Pi package as in production.
function harness(
  { invocation }: { invocation?: () => Promise<PiInvocation> } = { invocation: fixtureInvocation },
) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-jobs-subagent-tool-"));
  const agentDir = join(cwd, "user");
  mkdirSync(agentDir);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const tools = new Map<string, unknown>();
  const handlers = new Map<string, unknown>();
  const usages: UsageRecord[] = [];
  const messages: unknown[] = [];
  let usageFailure = false;
  const api = {
    registerTool(tool: { name: string }) {
      tools.set(tool.name, tool);
    },
    registerMessageRenderer() {},
    on(name: string, handler: unknown) {
      handlers.set(name, handler);
    },
    appendUsage(record: UsageRecord) {
      if (usageFailure) throw new Error("controlled session write failure");
      usages.push(record);
    },
    sendMessage(message: unknown) {
      messages.push(message);
    },
    getSettings: () => ({}),
  };
  // Deliberately partial host double: these are the only registration APIs the extension may use.
  registerJobs(api as unknown as ExtensionAPI, { invocation });
  // Registration erases the tools' generic arguments at the unknown boundary above.
  const tool = tools.get("subagent") as ToolDefinition<
    typeof Parameters,
    SubagentResult | undefined
  >;
  const background = tools.get("background") as ToolDefinition<
    typeof BackgroundParameters,
    BackgroundResult
  >;
  // The execution fixture supplies only the context fields consumed by these tools.
  const context = {
    cwd,
    model: undefined,
    thinkingLevel: "high",
    isProjectTrusted: () => false,
    isIdle: () => true,
    sessionManager: { getSessionId: () => "fixture-session", getSessionFile: () => undefined },
    ui: { setStatus: () => {} },
  } as unknown as ExtensionToolContext;
  const emit = async (event: string, data: unknown) => {
    const handler = handlers.get(event);
    if (typeof handler === "function") await handler(data, context);
  };
  cleanups.push(async () => {
    await emit("session_shutdown", {});
    rmSync(cwd, { recursive: true, force: true });
  });
  return {
    tool,
    context,
    cwd,
    emit,
    usages,
    messages,
    failUsage: () => {
      usageFailure = true;
    },
    call: async (input: BackgroundInput, signal?: AbortSignal) =>
      (await background.execute("background", input, signal, undefined, context)).details,
    captures: (): Capture[] =>
      readdirSync(cwd)
        .filter((file) => file.startsWith("capture-"))
        .map((file) => JSON.parse(readFileSync(join(cwd, file), "utf8"))),
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error("Tool fixture synchronization timed out.");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
