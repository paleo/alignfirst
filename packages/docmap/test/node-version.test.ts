import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NODE_HINT_VARIABLE, runCli, unsupportedNodeHint } from "../src/node-version.js";

const realVersions = process.versions;
let directory: string;
let stderr: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "node-version-"));
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  vi.stubEnv(NODE_HINT_VARIABLE, undefined);
});

afterEach(() => {
  Object.defineProperty(process, "versions", { value: realVersions, configurable: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe("unsupportedNodeHint", () => {
  it.each([
    { running: "18.20.8", range: ">=22.11.0", hinted: true },
    { running: "22.9.0", range: ">=22.11.0", hinted: true },
    { running: "22.11.0", range: ">=22.11.0", hinted: false },
    { running: "23.0.0", range: ">=22.11.0", hinted: false },
    { running: "18.20.8", range: "^22.11.0", hinted: false },
  ])("Node.js $running against $range: hinted $hinted", ({ running, range, hinted }) => {
    runOn({ node: running });
    expect(unsupportedNodeHint(packageWith(range)) !== undefined).toBe(hinted);
  });

  it("names the minimum the user must install", () => {
    runOn({ node: "20.20.2" });
    expect(unsupportedNodeHint(packageWith(">=22.13.0"))).toContain("22.13");
  });

  it("stays silent under Bun", () => {
    runOn({ node: "18.20.8", bun: "1.4.5" });
    expect(unsupportedNodeHint(packageWith(">=22.11.0"))).toBeUndefined();
  });

  it("stays silent when the parent CLI reports the hint", () => {
    runOn({ node: "18.20.8" });
    vi.stubEnv(NODE_HINT_VARIABLE, "off");
    expect(unsupportedNodeHint(packageWith(">=22.11.0"))).toBeUndefined();
  });
});

describe("runCli", () => {
  it("ends a nonzero exit with the hint on an unsupported Node.js", async () => {
    runOn({ node: "20.20.2" });
    expect(await runCli(packageWith(">=22.13.0"), () => 2)).toBe(2);
    expect(stderr).toContain("22.13");
  });

  it("adds nothing to a successful exit on an unsupported Node.js", async () => {
    runOn({ node: "20.20.2" });
    expect(await runCli(packageWith(">=22.13.0"), () => 0)).toBe(0);
    expect(stderr).toBe("");
  });

  it("turns a crash into exit 1 with the error and the hint on an unsupported Node.js", async () => {
    runOn({ node: "18.20.8" });
    const code = await runCli(packageWith(">=22.11.0"), () => {
      throw new TypeError("toSorted is not a function");
    });
    expect(code).toBe(1);
    expect(stderr).toContain("toSorted is not a function");
    expect(stderr).toContain("22.11");
  });

  it("propagates a crash unchanged on a supported Node.js", async () => {
    runOn({ node: "22.11.0" });
    const error = new Error("boom");
    await expect(
      runCli(packageWith(">=22.11.0"), () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(stderr).toBe("");
  });
});

function runOn(versions: { node: string; bun?: string }): void {
  Object.defineProperty(process, "versions", { value: versions, configurable: true });
}

function packageWith(range: string): URL {
  const path = join(directory, "package.json");
  writeFileSync(path, JSON.stringify({ engines: { node: range } }));
  return pathToFileURL(path);
}
