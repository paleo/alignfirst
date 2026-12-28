import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RESPAWN_ARGUMENT } from "@alignfirst/workspace";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeInitialSessionFile } from "../src/code/session-file.js";
import {
  makeCompanionProject,
  makeTempDir,
  packageVersion,
  runMain,
  writeConfig,
  writeSettings,
} from "./helpers.js";

const OTHER_VERSION = "0.0.1-pinned";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("alignfirst CLI", () => {
  it("reports the installed package version", async () => {
    expect((await runMain(["--version"], { cwd: temp() })).stdout.trim()).toBe(packageVersion);
  });

  it("rejects retired settings for project commands while help/version remain usable", async () => {
    const cwd = temp();
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cli: ">=1.0.0" }),
    );
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("/cli");
    expect((await runMain(["--help"], { cwd })).code).toBe(0);
    expect((await runMain(["--version"], { cwd })).code).toBe(0);
    expect((await runMain(["config"], { cwd })).code).toBe(1);
  });

  it("does not load the retired filename", async () => {
    const cwd = temp();
    writeFileSync(join(cwd, ".alignfirst.json"), "{");
    expect((await runMain(["conventions"], { cwd })).code).toBe(0);
  });

  it("fails project commands on an invalid registry", async () => {
    const { root, home, project } = makeCompanionProject({ docs: "yes" });
    dirs.push(root);
    const result = await runMain(["conventions"], { cwd: project, home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(join(home, ".alignfirst", "companions", "registry.json"));
  });
});

describe("assistant commands", () => {
  it("rejects an unknown assistant command", async () => {
    const result = await runMain(["assistant", "status"], { cwd: temp() });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
  });

  it.each([
    [["guide", "code"], "assistant guide code"],
    [["guide", "--channel", "slack", "code"], "assistant guide code"],
    [["guide", "working-session"], "assistant guide working-session"],
    [["assistant", "guide", "spec"], "guide spec"],
    [["assistant", "guide", "overview"], "guide overview"],
  ])("refuses %j and names the other guide", async (args, other) => {
    const result = await runMain(args, { cwd: temp() });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`alignfirst ${other}\``);
  });

  it("runs code quota, project list and assistant guide outside a Git project", async () => {
    const cwd = temp();
    const home = temp();
    writeConfig(home, { code: { harness: "claude" } });
    const codeOverrides = { quotaReader: async () => ({ text: "synthetic limits", limits: [] }) };
    const quota = await runMain(["code", "quota"], { cwd, home, codeOverrides });
    expect(quota.code, quota.stderr).toBe(0);
    expect(quota.stdout).toContain("synthetic limits");
    const list = await runMain(["project", "list", "--json"], { cwd, home });
    expect(list.code, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout).projects).toEqual([]);
    const guide = await runMain(["assistant", "guide"], { cwd, home });
    expect(guide.code, guide.stderr).toBe(0);
  });
});

describe("delegated coding agent", () => {
  const DELEGATED = { ALIGNFIRST_DELEGATED_AGENT: "1" };

  it.each([
    [["code", "status", "--help"]],
    [["code", "quota"]],
    [["feedback", "list"]],
    [["assistant", "guide"]],
    [["assistant", "awareness"]],
  ])("refuses %j", async (args) => {
    const result = await runMain(args, { cwd: temp(), env: DELEGATED });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("reserved for the assistant");
  });

  it.each([[["assistant", "context"]], [["project", "list"]], [["guide", "spec"]]])(
    "allows %j",
    async (args) => {
      const result = await runMain(args, { cwd: temp(), env: DELEGATED });
      expect(result.code, result.stderr).toBe(0);
    },
  );
});

describe("alignfirst CLI version pin", () => {
  it.each(["constructor", "toString", "hasOwnProperty"])(
    "reports %s setup as an unknown command",
    async (command) => {
      const result = await runMain([command, "setup"], { cwd: temp() });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(command);
    },
  );

  it("fails project commands under another version than the project pin", async () => {
    const cwd = temp();
    const file = writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(packageVersion);
    expect(result.stderr).toContain(OTHER_VERSION);
    expect(result.stderr).toContain(file);
    for (const args of [["--version"], ["config"], ["doctor"]])
      expect((await runMain(args, { cwd })).code).toBe(0);
  });

  it("reports the mismatch before validating the rest of the project configuration", async () => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION, futureField: true });
    const result = await runMain(["conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(OTHER_VERSION);
  });

  it("lets the project pin take precedence over the global pin", async () => {
    const cwd = temp();
    const home = temp();
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(
      join(home, ".alignfirst", "settings.json"),
      JSON.stringify({ cliVersion: OTHER_VERSION }),
    );
    expect((await runMain(["conventions"], { cwd, home })).code).toBe(1);
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: packageVersion });
    expect((await runMain(["conventions"], { cwd, home })).code).toBe(0);
  });

  it("ignores an invalid global pin with one warning and runs without a machine pin", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = temp();
    const path = writeSettings(home, { cliVersion: "^1.2.3" });
    expect((await runMain(["conventions"], { cwd: temp(), home })).code).toBe(0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("cliVersion"));
    expect(warn.mock.calls[0]?.[0]).toContain(path);
  });

  it("applies a valid global pin beside an invalid sync section", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = temp();
    writeSettings(home, { cliVersion: OTHER_VERSION, sync: { retryMs: -1 } });
    const result = await runMain(["conventions"], { cwd: temp(), home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(OTHER_VERSION);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("sync.retryMs"));
  });

  it("reads code status under another version than the pin", async () => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    writeInitialSessionFile(join(cwd, ".plans", "_sessions", "20260829-115529.md"), {
      status: "succeeded",
      role: "agent",
      agent: "claude",
      profile: null,
      protocol: null,
      ticket: null,
      model: null,
      effort: null,
      sessionId: "pinned-session",
      command: "alignfirst code new",
      meta: null,
      assistantId: null,
      agentId: null,
      owner: null,
      dispatcher: false,
      pid: null,
      pidStartTime: null,
      machineId: null,
      cwd,
      startedAt: "2026-08-29T11:55:29.000Z",
      endedAt: "2026-08-29T11:56:29.000Z",
      exitReason: "completed",
      limitResetsAt: null,
      contextTokens: null,
      contextCompacted: false,
      contextTokensError: null,
    });
    const status = await runMain(["code", "status", "--no-ticket"], { cwd, home: temp() });
    expect(status.code, status.stderr).toBe(0);
    expect(status.stdout).toContain("sessionId: pinned-session");
    const quota = await runMain(["code", "quota"], { cwd, home: temp() });
    expect(quota.code).toBe(1);
    expect(quota.stderr).toContain(OTHER_VERSION);
  });

  // A self-removal respawns `workspace remove` in the main worktree, whose pin may differ.
  it("runs a respawn under another version than the pin", async () => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    // The temporary directory is no Git repository, so the command fails after the check.
    const result = await runMain([RESPAWN_ARGUMENT, "workspace", "remove", cwd], { cwd });
    expect(result.stderr).not.toContain(OTHER_VERSION);
  });

  it("checks the pin of a command that the kernel never respawns", async () => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    const result = await runMain([RESPAWN_ARGUMENT, "conventions"], { cwd });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(OTHER_VERSION);
  });

  // Workspace setup and cross-worktree stops launch them with the caller's CLI.
  it.each([
    [["workspace", "setup"]],
    [["workspace", "--json", "wait"]],
    [["workspace", "__finalize"]],
    [["dev", "setup"]],
    [["dev", "down"]],
  ])("runs %j under another version than the pin", async (args) => {
    const cwd = temp();
    writeProjectConfig(cwd, { schemaVersion: 1, cliVersion: OTHER_VERSION });
    // The temporary directory is no Git repository, so the command fails after the check.
    const result = await runMain(args, { cwd });
    expect(result.stderr).not.toContain(OTHER_VERSION);
  });
});

function writeProjectConfig(dir: string, config: object): string {
  const file = join(dir, "alignfirst.json");
  writeFileSync(file, JSON.stringify(config));
  return file;
}

function temp(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}
