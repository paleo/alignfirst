import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { MainOptions } from "../../src/context.js";
import { makeTempDir, NPX_ENV, runMain, writeSettings } from "../helpers.js";

const TARGET = "9.9.9";
const TARGET_EXIT_CODE = 42;
const dirs: string[] = [];

declare global {
  var recordedHandovers: MainOptions[] | undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.recordedHandovers = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("handover to a release of the store", () => {
  it("runs the default release for a redirected runner call, without the runner variables", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { home, cwd, bin } = makeStore(TARGET);
    writeSettings(home, { preferInstalled: true, sync: { retryMs: -1 } });
    const result = await runMain(["conventions"], { cwd, home, env: { ...NPX_ENV, PATH: "" } });
    expect(result.code).toBe(TARGET_EXIT_CODE);
    const [options] = handoverCalls();
    expect(options.evidence?.entryPoint).toBe(bin);
    expect(options.argv?.slice(2)).toEqual(["conventions"]);
    expect(runnerVariables(options.env)).toEqual([]);
    expect(runnerVariables(options.evidence?.env)).toEqual([]);
    // The target release prints the warnings of the settings; the launching one prints none.
    expect(warn).not.toHaveBeenCalled();
  });

  it("runs the project pin from the store over the default release", async () => {
    const { home, cwd } = makeStore(TARGET, "8.8.8");
    writeSettings(home, { preferInstalled: true });
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cliVersion: TARGET }),
    );
    const result = await runMain(["conventions"], { cwd, home, env: { ...NPX_ENV, PATH: "" } });
    expect(result.code).toBe(TARGET_EXIT_CODE);
    expect(handoverCalls()).toHaveLength(1);
  });

  it("runs the default release over the project pin for the skills commands", async () => {
    const { home, cwd, bin } = makeStore(TARGET);
    writeRelease(home, "8.8.8");
    writeSettings(home, { preferInstalled: true });
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cliVersion: "8.8.8" }),
    );
    const result = await runMain(["skills", "update"], {
      cwd,
      home,
      env: { ...NPX_ENV, PATH: "" },
    });
    expect(result.code).toBe(TARGET_EXIT_CODE);
    expect(handoverCalls().map(({ evidence }) => evidence?.entryPoint)).toEqual([bin]);
  });

  it("keeps the mismatch failure for a runner call without preferInstalled", async () => {
    const { home, cwd } = makeStore(TARGET);
    writeFileSync(
      join(cwd, "alignfirst.json"),
      JSON.stringify({ schemaVersion: 1, cliVersion: TARGET }),
    );
    const result = await runMain(["conventions"], { cwd, home, env: { ...NPX_ENV, PATH: "" } });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(TARGET);
    expect(globalThis.recordedHandovers).toBeUndefined();
  });

  it.each([
    { label: "setup guide", args: ["setup", "guide"], heading: "# Setup Guide" },
    { label: "setup status", args: ["setup", "status"], heading: "# Project state" },
  ])(
    "runs $label on the launched release when the target predates the setup split",
    async ({ args, heading }) => {
      const { home, cwd } = makeStore("0.27.0");
      writeSettings(home, { preferInstalled: true });
      const result = await runMain(args, { cwd, home, env: { ...NPX_ENV, PATH: "" } });
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain(heading);
      expect(globalThis.recordedHandovers).toBeUndefined();
    },
  );

  it("hands setup guide over once the target includes the setup split", async () => {
    const { home, cwd } = makeStore("0.28.0");
    writeSettings(home, { preferInstalled: true });
    const result = await runMain(["setup", "guide"], { cwd, home, env: { ...NPX_ENV, PATH: "" } });
    expect(result.code).toBe(TARGET_EXIT_CODE);
    expect(handoverCalls()).toHaveLength(1);
  });
});

describe("handover under ALIGNFIRST_HOME", () => {
  // The older release would read and write the default home.
  it("fails a call that a release without the variable would run", async () => {
    const { run } = makePinnedAlignfirstHome();
    const result = await run(["conventions"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("0.27.0");
    expect(result.stderr).toContain("ALIGNFIRST_HOME");
    expect(globalThis.recordedHandovers).toBeUndefined();
  });

  it("runs a pin-exempt call in the running release", async () => {
    const { run } = makePinnedAlignfirstHome();
    const result = await run(["config", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveProperty("locations");
    expect(globalThis.recordedHandovers).toBeUndefined();
    expect(result.stderr).toContain("0.27.0");
  });
});

/** An AlignFirst home whose settings pin a release that ignores the variable. */
function makePinnedAlignfirstHome() {
  const { home, cwd } = makeStore("0.27.0", TARGET);
  const alignfirstHome = join(home, "other");
  mkdirSync(alignfirstHome);
  writeFileSync(
    join(alignfirstHome, "settings.json"),
    JSON.stringify({ preferInstalled: true, cliVersion: "0.27.0" }),
  );
  const env = { ...NPX_ENV, PATH: "", ALIGNFIRST_HOME: alignfirstHome };
  return { run: (args: string[]) => runMain(args, { cwd, home, env }) };
}

/** A store whose release `version` holds a stub `main` that records its options. */
function makeStore(version: string, defaultVersion = version) {
  const home = makeTempDir("alignfirst-handover-");
  dirs.push(home);
  const cwd = join(home, "project");
  mkdirSync(cwd);
  const store = join(home, ".alignfirst", "install");
  const bin = writeRelease(home, version);
  writeFileSync(join(store, "current-version"), `${defaultVersion}\n`);
  writeFileSync(
    join(store, "install.json"),
    JSON.stringify({ schemaVersion: 1, runtime: { kind: "node", path: process.execPath } }),
  );
  return { home, cwd, bin };
}

/** Adds a release whose stub `main` records its options. Returns its bin. */
function writeRelease(home: string, version: string): string {
  const store = join(home, ".alignfirst", "install");
  const tree = join(store, "releases", version, "node_modules", "alignfirst");
  mkdirSync(join(tree, "dist"), { recursive: true });
  mkdirSync(join(tree, "bin"));
  writeFileSync(join(tree, "bin", "alignfirst.mjs"), "");
  writeFileSync(
    join(tree, "package.json"),
    JSON.stringify({ name: "alignfirst", version, type: "module" }),
  );
  writeFileSync(
    join(tree, "dist", "cli.js"),
    `export async function main(options) {
  globalThis.recordedHandovers = [...(globalThis.recordedHandovers ?? []), options];
  return ${TARGET_EXIT_CODE};
}
`,
  );
  return join(tree, "bin", "alignfirst.mjs");
}

function handoverCalls(): MainOptions[] {
  const calls = globalThis.recordedHandovers;
  if (calls === undefined) throw new Error("the target release did not run");
  return calls;
}

function runnerVariables(env: Readonly<Record<string, string | undefined>> | undefined): string[] {
  return Object.keys(env ?? {}).filter((name) => name.startsWith("npm_"));
}
