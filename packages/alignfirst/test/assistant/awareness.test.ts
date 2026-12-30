import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { QuotaReader } from "../../src/code/quota.js";
import type { QuotaReport } from "../../src/harness/quota-reader.js";
import { storePath } from "../../src/store/database.js";
import {
  alignfirstHomeOf,
  makeTempDir,
  runMain,
  type RunResult,
  writeSettings,
} from "../helpers.js";

const ASSISTANT: NodeJS.ProcessEnv = { ALIGNFIRST_ASSISTANT_ID: "aaaaaaaa" };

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

  // `HOME` selects an account too: the CLI cannot tell which profiles share one.
  it("prints one line for the profiles with the same warning, and hides no other one", async () => {
    const home = makeHome({
      first: { harness: "claude" },
      second: { harness: "pi", quota: { source: "claude" } },
      third: { harness: "claude", env: { HOME: "/other" } },
    });
    const result = await awareness(home, async (_source, { env }) => ({
      text: "",
      limits: [{ label: "week", usedPercent: env.HOME === "/other" ? 95 : 80 }],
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

  it("prints the messages of the caller after the quota lines", async () => {
    const home = makeHome({ work: { harness: "claude" } }, { awareness: true });
    await sendTo("assistant:aaaaaaaa", home);
    const { code, stdout } = await awareness(home, busyWeek, ASSISTANT);
    expect(code).toBe(0);
    expect(stdout).toMatch(/80%.*Message text/s);
    const again = await awareness(home, busyWeek, ASSISTANT);
    expect(again.stdout).toContain("80%");
    expect(again.stdout).not.toContain("Message text");
  });

  // Its supervisor delivers its messages.
  it("gives a dispatcher session the quota lines alone", async () => {
    const home = makeHome({ work: { harness: "claude" } }, { awareness: true });
    await sendTo("assistant:aaaaaaaa", home);
    const dispatcher = { ...ASSISTANT, ALIGNFIRST_DISPATCHER: "1" };
    const result = await awareness(home, busyWeek, dispatcher);
    expect(result.code, result.stderr).toBe(0);
    expect(linesOf(result)).toEqual([expect.stringContaining("80%")]);
    expect((await awareness(home, busyWeek, ASSISTANT)).stdout).toContain("Message text");
  });

  it("fails after the quota lines when the messages cannot be read", async () => {
    const home = makeHome({ work: { harness: "claude" } });
    mkdirSync(storePath(alignfirstHomeOf(home)));
    const result = await awareness(home, busyWeek, ASSISTANT);
    expect(result.code).toBe(1);
    expect(linesOf(result)).toEqual([expect.stringContaining("80%")]);
  });
});

async function busyWeek(): Promise<QuotaReport> {
  return { text: "", limits: [{ label: "week", usedPercent: 80 }] };
}

async function sendTo(address: string, home: string): Promise<void> {
  const args = ["message", "send", "--to", address, "-m", "Message text"];
  const result = await runMain(args, { cwd: home, home });
  expect(result.code, result.stderr).toBe(0);
}

function makeHome(profiles: Record<string, object>, settings: object = {}): string {
  const root = makeTempDir("alignfirst-awareness-");
  dirs.push(root);
  const home = join(root, "home");
  writeSettings(home, { ...settings, code: { profiles } });
  return home;
}

function awareness(
  home: string,
  quotaReader: QuotaReader,
  env: NodeJS.ProcessEnv = {},
): Promise<RunResult> {
  const codeOverrides = { quotaReader };
  return runMain(["assistant", "awareness"], { cwd: home, home, env, codeOverrides });
}

function linesOf({ stdout }: RunResult): string[] {
  return stdout.split("\n").filter((line) => line !== "");
}
