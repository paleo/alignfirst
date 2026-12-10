import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { launchManaged, type ManagedProcess } from "../src/process-tree.js";
import { waitFor } from "./host-fixture.js";

const cli = fileURLToPath(
  new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")),
);
const provider = fileURLToPath(new URL("./fixtures/steps-provider.ts", import.meta.url));
const extension = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("actual Pi under a harness", () => {
  it("reports its jobs in the status record and leaves their notices to the next prompt", async () => {
    const pi = launch({
      args: ["--mode", "rpc"],
      env: {
        PI_JOBS_HARNESS: "1",
        STEPS_CHILD: JSON.stringify([
          start({ command: "while [ ! -f release ]; do sleep 0.02; done" }),
          start({ command: "sleep 30", unref: true }),
          { text: "started" },
          { text: "noticed" },
        ]),
      },
    });
    pi.send({ type: "prompt", message: "Start the jobs." });
    await waitFor(() => pi.count("agent_settled") === 1, 10_000);
    writeFileSync(join(pi.cwd, "release"), "go");
    await waitFor(() => pi.statuses().length === 2, 10_000);
    pi.send({ type: "prompt", message: "Report." });
    await waitFor(() => pi.count("agent_settled") === 2, 10_000);
    expect(pi.statuses()).toEqual([
      { running: 1, ended: 0 },
      { running: 0, ended: 1 },
      { running: 0, ended: 0 },
    ]);
    expect(pi.count("agent_start")).toBe(2);
    const id = pi.startedJobs()[0];
    expect(userTexts(pi.request(4)).some((text) => text.includes(id))).toBe(true);
  }, 20_000);

  it("returns to a real parent the answer of the child's wake turn", async () => {
    const pi = launch({
      args: ["--mode", "json", "--print"],
      env: {
        STEPS_PARENT: JSON.stringify([
          { tool: "subagent", arguments: { task: "Run the short job." } },
          { text: "parent done" },
        ]),
        STEPS_CHILD: JSON.stringify([
          start({ command: "sleep 0.2" }),
          { text: "child first" },
          { text: "child woke" },
        ]),
      },
      tools: "subagent",
    });
    pi.managed.child.stdin.end("Delegate.");
    expect((await pi.managed.exited).code, pi.stderr()).toBe(0);
    const results = pi.records.filter(
      (record) => record.type === "tool_execution_end" && record.toolName === "subagent",
    );
    expect(results).toMatchObject([
      { result: { structuredContent: { status: "succeeded", output: "child woke" } } },
    ]);
  }, 20_000);
});

function start(input: Record<string, unknown>) {
  return { tool: "background", arguments: { action: "start", ...input } };
}

interface LaunchOptions {
  args: string[];
  env: Record<string, string>;
  tools?: string;
}

// The Pi under test loads the extension explicitly; a subagent child loads it from the settings.
function launch({ args, env, tools = "background" }: LaunchOptions) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-jobs-harness-"));
  const config = join(cwd, "config");
  const captures = join(cwd, "captures");
  mkdirSync(config);
  mkdirSync(captures);
  writeFileSync(
    join(config, "settings.json"),
    JSON.stringify({
      extensions: [provider, extension],
      defaultProvider: "steps-fixture",
      defaultModel: "local",
      skills: [],
      promptTemplates: [],
      compaction: { enabled: false },
      retry: { enabled: false },
    }),
  );
  const records: Record<string, unknown>[] = [];
  let pending = "";
  let stderr = "";
  const managed: ManagedProcess = launchManaged({
    command: process.execPath,
    args: [
      cli,
      ...args,
      "--no-session",
      "--no-extensions",
      "-e",
      provider,
      "-e",
      extension,
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-themes",
      "--offline",
      "--model",
      "steps-fixture/local",
      "--tools",
      tools,
    ],
    cwd,
    env: {
      ...process.env,
      HOME: cwd,
      PI_CODING_AGENT_DIR: config,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      STEPS_CAPTURE_DIR: captures,
      ...env,
    },
    stdout(chunk) {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim() !== "") records.push(JSON.parse(line));
    },
    stderr(chunk) {
      stderr += chunk.toString();
    },
    inputError: () => {},
  });
  cleanups.push(async () => {
    await managed.stop(Date.now());
    rmSync(cwd, { recursive: true, force: true });
  });
  return {
    cwd,
    managed,
    records,
    stderr: () => stderr,
    send(command: Record<string, unknown>) {
      managed.child.stdin.write(`${JSON.stringify(command)}\n`);
    },
    count: (type: string) => records.filter((record) => record.type === type).length,
    statuses: () =>
      records.flatMap((record) =>
        record.type === "extension_ui_request" &&
        record.method === "setStatus" &&
        record.statusKey === "jobs" &&
        typeof record.statusText === "string"
          ? [JSON.parse(record.statusText)]
          : [],
      ),
    startedJobs: () =>
      records.flatMap((record) => {
        const id = record.type === "tool_execution_end" ? jobId(record.result) : undefined;
        return id === undefined ? [] : [id];
      }),
    request: (index: number): TranscriptContext =>
      JSON.parse(readFileSync(join(captures, `${managed.child.pid}-${index}.json`), "utf8")),
  };
}

function jobId(result: unknown): string | undefined {
  if (!isRecord(result) || !isRecord(result.details) || !isRecord(result.details.job)) return;
  return typeof result.details.job.id === "string" ? result.details.job.id : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function userTexts(context: TranscriptContext): string[] {
  return context.messages.flatMap((message) => {
    if (message.role !== "user") return [];
    if (typeof message.content === "string") return [message.content];
    return message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
  });
}
