import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { QuotaReader } from "../../src/code/quota.js";
import { makeTempDir, type RunResult, runMain, writeSettings } from "../helpers.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("assistant awareness", () => {
  it("prints the limits that have reached 60%, and those alone", async () => {
    const home = makeHome({ work: { harness: "claude" } });
    const result = await awareness(home, async () => ({
      text: "",
      limits: [
        { label: "short window", usedPercent: 59, resets: "tonight" },
        { label: "long window", usedPercent: 60, resets: "next Monday" },
      ],
    }));
    expect(result.code, result.stderr).toBe(0);
    const [line, ...others] = linesOf(result);
    expect(others).toEqual([]);
    for (const data of ["work", "long window", "60%", "next Monday"]) expect(line).toContain(data);
  });

  it("prints nothing under 60%", async () => {
    const home = makeHome({ work: { harness: "claude" } });
    const result = await awareness(home, async () => ({
      text: "the report of code quota",
      limits: [{ label: "short window", usedPercent: 59 }],
    }));
    expect(result).toMatchObject({ code: 0, stdout: "" });
  });

  it("prints one line for the profiles that share an account, and one per other account", async () => {
    const home = makeHome({
      first: { harness: "claude", configDir: "/shared" },
      second: { harness: "pi", quota: { source: "claude", configDir: "/shared" } },
      third: { harness: "claude", configDir: "/other" },
    });
    const result = await awareness(home, async () => ({
      text: "",
      limits: [{ label: "week", usedPercent: 80 }],
    }));
    const lines = linesOf(result);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/first.*second/);
    expect(lines[1]).toContain("third");
  });

  it("reports a failed reading on one line without failing, nor hiding the other accounts", async () => {
    const home = makeHome({ broken: { harness: "codex" }, work: { harness: "claude" } });
    const result = await awareness(home, async (source) => {
      if (source === "codex") throw new Error("limits unavailable");
      return { text: "", limits: [{ label: "week", usedPercent: 80 }] };
    });
    expect(result.code).toBe(0);
    const lines = linesOf(result);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/broken.*limits unavailable/);
    expect(lines[1]).toMatch(/work.*80%/);
  });

  it("reports profiles that do not resolve on one line without failing", async () => {
    const home = makeHome({ work: { harness: "bogus" } });
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const reader = vi.fn<QuotaReader>();
    const result = await awareness(home, reader);
    expect(result.code, result.stderr).toBe(0);
    expect(linesOf(result)).toEqual([expect.stringContaining("code.profiles.work")]);
    expect(reader).not.toHaveBeenCalled();
  });
});

function makeHome(profiles: Record<string, object>): string {
  const root = makeTempDir("alignfirst-awareness-");
  dirs.push(root);
  const home = join(root, "home");
  writeSettings(home, { code: { profiles } });
  return home;
}

function awareness(home: string, quotaReader: QuotaReader): Promise<RunResult> {
  return runMain(["assistant", "awareness"], { cwd: home, home, codeOverrides: { quotaReader } });
}

function linesOf({ stdout }: RunResult): string[] {
  return stdout.split("\n").filter((line) => line !== "");
}
