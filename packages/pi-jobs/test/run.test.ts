import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyUsage } from "../src/json-output.js";
import type { PiAssignment, PiOutcome, PiProcessOptions } from "../src/pi-process.js";
import {
  type PrepareContext,
  prepareAssignment,
  type RunContext,
  runAssignment,
} from "../src/run.js";

type Context = PrepareContext & RunContext;

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("subagent assignment", () => {
  it.each([
    {},
    { task: " " },
    { task: "x", thinking: "extreme" },
    { task: "x", tasks: [{ task: "y" }] },
  ])("rejects invalid input %#", async (input) => {
    await expect(dispatch(input, context())).rejects.toThrow();
  });

  it("resolves cwd from parent and model/thinking independently from dispatch snapshots", async () => {
    const ctx = context();
    mkdirSync(join(ctx.agentDir ?? "", "agents"), { recursive: true });
    writeFileSync(
      join(ctx.agentDir ?? "", "agents", "named.md"),
      "---\nname: named\ndescription: fixture\nmodel: profile/model\n---\nPrompt",
    );
    const captured: PiAssignment[] = [];
    ctx.runner = async (assignment) => {
      captured.push(assignment);
      return success(assignment.task);
    };
    await dispatch({ task: "one", agent: "named", cwd: "child", thinking: "low" }, ctx);
    const overridden = await dispatch({ task: "two", agent: "named", model: "task/model" }, ctx);
    await dispatch({ task: "three" }, ctx);
    expect(captured[0]).toMatchObject({
      cwd: join(ctx.cwd, "child"),
      model: "profile/model",
      thinking: "low",
    });
    expect(captured[1]).toMatchObject({ model: "task/model", thinking: "high" });
    expect(captured[2]).toMatchObject({
      profile: { name: "default", source: "bundled" },
      model: "parent/model",
      thinking: "high",
    });
    expect(overridden.data).toMatchObject({ model: "task/model", thinking: "high" });
  });

  it("keeps parent project profile discovery independent of task cwd", async () => {
    const ctx = context();
    for (const dir of [ctx.cwd, join(ctx.cwd, "child")]) {
      mkdirSync(join(dir, ".pi", "agents"), { recursive: true });
      writeFileSync(
        join(dir, ".pi", "agents", "default.md"),
        `---\nname: default\ndescription: fixture\nmodel: ${dir === ctx.cwd ? "parent/profile" : "wrong/profile"}\n---\nPrompt`,
      );
    }
    const result = await dispatch(
      { task: "work", cwd: "child", agentScope: "both" },
      { ...ctx, trusted: true },
    );
    expect(result.data).toMatchObject({
      model: "parent/profile",
      agentSource: "project",
      cwd: join(ctx.cwd, "child"),
    });
    await expect(dispatch({ task: "work", agentScope: "both" }, ctx)).rejects.toThrow();
  });

  it("refuses oversized result metadata before launch", async () => {
    const ctx = context();
    let launches = 0;
    ctx.runner = async (assignment) => {
      ++launches;
      return success(assignment.task);
    };
    await expect(dispatch({ task: "x", model: "m".repeat(9 * 1024) }, ctx)).rejects.toThrow();
    expect(launches).toBe(0);
  });

  it("bounds the answer to 40 KiB and the model content to 50 KiB", async () => {
    const ctx = context();
    ctx.runner = async () => ({
      ...success("😀".repeat(30_000)),
      error: "diagnostic".repeat(2000),
    });
    const result = await dispatch({ task: "x" }, ctx);
    expect(Buffer.byteLength(result.data.output)).toBeLessThanOrEqual(40 * 1024);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(50 * 1024);
    expect(result.data.truncated).toBe(true);
  });
});

async function dispatch(input: unknown, ctx: Context) {
  return runAssignment(prepareAssignment(input, ctx), ctx);
}

function context(): Context {
  const cwd = mkdtempSync(join(tmpdir(), "pi-jobs-subagent-run-"));
  directories.push(cwd);
  return {
    cwd,
    agentDir: join(cwd, "user"),
    model: "parent/model",
    thinking: "high",
    trusted: false,
    signal: new AbortController().signal,
    active: () => true,
    own: () => {},
    release: () => {},
    runner: async (assignment: PiAssignment, _options: PiProcessOptions) =>
      success(assignment.task),
  };
}

function success(output: string): PiOutcome {
  return {
    status: "succeeded",
    output,
    truncated: false,
    usage: { ...emptyUsage(), input: 2, output: 3, totalTokens: 5 },
    modelUsage: [],
  };
}
