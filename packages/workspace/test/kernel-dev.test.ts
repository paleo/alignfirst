import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseDevArgs } from "../src/cli.js";
import { type DevServerConfig, runDevServer } from "../src/dev-server.js";
import { ConfigError, WorkspaceError } from "../src/errors.js";
import { watchdogLogPath } from "../src/helpers.js";
import { isProcessAlive } from "../src/process-control.js";
import type { CallbackServer, SpawnServer } from "../src/server-descriptor.js";
import { updateWorkspaces } from "../src/workspaces.js";
import {
  addWorktree,
  createKernelFixture,
  devEntries,
  devEntry,
  devStates,
  exitedPid,
  MANIFEST_RECIPE,
  ownProcess,
  sleeper,
  writeDevEntries,
  writeDevStates,
  type KernelFixture,
  registryDir,
  removeKernelFixtures,
  requiredEntry,
  runKernel,
} from "./kernel-fixture.js";

afterEach(removeKernelFixtures);

interface CallbackEvent {
  event: "start" | "stop";
  label: string;
  name: string;
  cwd: string;
  ports: Record<string, number>;
}

describe("dev startup settings", () => {
  it("rejects a startup override before claims, setup, file writes or stopping a live instance", async () => {
    const fx = createKernelFixture();
    let setups = 0;
    const config = devConfig({
      setup: () => void ++setups,
      runFiles: [{ path: "run.env", source: { kind: "content", content: "generated\n" } }],
      resolveStartSettings: () => {
        throw new ConfigError("Invalid maxConcurrentDevServers override.");
      },
    });
    const files = ["workspaces.json", "dev-servers.json", "dev-startups.json"]
      .map((name) => join(registryDir(fx), name))
      .concat(join(fx.repo, "run.env"));
    const bytes = () =>
      files.map((path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined));
    const before = bytes();
    await expect(dev(fx, config, ["up"])).rejects.toThrow(ConfigError);
    expect(bytes()).toEqual(before);
    expect(setups).toBe(0);
    await dev(fx, config, ["setup"]);
    const pid = sleeper();
    writeDevEntries(fx, [devEntry("app", fx.repo, pid)]);
    writeFileSync(join(fx.repo, "run.env"), "hand edited\n");
    const running = bytes();
    await expect(dev(fx, config, ["restart"])).rejects.toThrow(ConfigError);
    expect(isProcessAlive(pid)).toBe(true);
    expect(bytes()).toEqual(running);
    for (const args of [["status"], ["list"], ["down"], ["setup", "--force"]])
      await dev(fx, config, args);
    expect(isProcessAlive(pid)).toBe(false);
    expect(setups).toBe(2);
  });
});

describe("dev spawn servers", () => {
  it("keeps a package-cwd server's log under the root runtime with a URI-encoded label", async () => {
    const fx = createKernelFixture();
    mkdirSync(join(fx.repo, "packages/api"), { recursive: true });
    const config = devConfig({
      servers: [
        {
          kind: "spawn",
          name: "api/name",
          exec: {
            command: "sh",
            args: ["-c", "pwd; echo READY; exec sleep 600"],
            cwd: join(fx.repo, "packages/api"),
          },
          detectReady: (log) => log.includes("READY"),
        },
      ],
    });
    await dev(fx, config, ["up"]);
    const [entry] = devEntries(fx);
    ownProcess(entry.pids["api/name"]);
    expect(readFileSync(join(fx.repo, ".data/logs/api%2Fname.log"), "utf8")).toContain(
      `${join(fx.repo, "packages/api")}\nREADY`,
    );
    await dev(fx, config, ["down"]);
    expect(isProcessAlive(entry.pids["api/name"])).toBe(false);
  });
});

describe("dev callbacks", () => {
  it("stops with current callbacks and recorded identity, without resolving startup commands", async () => {
    const fx = createKernelFixture();
    const linked = addWorktree(fx, "linked/review", "review");
    await runKernel(fx, ["setup"], { cwd: linked });
    const { name } = requiredEntry(fx, linked);
    const pid = sleeper();
    writeDevEntries(fx, [devEntry(name, linked, pid)]);
    await updateWorkspaces(fx.repo, registryDir(fx), (registry) => {
      delete registry.workspaces[name];
    });
    const events: CallbackEvent[] = [];
    const config = devConfig({
      servers: [
        callback("docker", events),
        callback("cache", events),
        {
          kind: "spawn",
          name: "ready",
          exec: () => {
            throw new Error("Startup command must not resolve on stop");
          },
          detectReady: () => true,
        },
      ],
    });
    await dev(fx, config, ["down"], linked);
    expect(events).toEqual(
      ["cache", "docker"].map((label) => ({ event: "stop", label, name, cwd: linked, ports: {} })),
    );
    expect(devEntries(fx)).toEqual([]);
    expect(isProcessAlive(pid)).toBe(false);
  });

  it.each([false, true])(
    "rolls back only started callbacks and retains a failed rollback for retry, stop failure=%s",
    async (failStop) => {
      const fx = createKernelFixture();
      const events: CallbackEvent[] = [];
      let stopFails = failStop;
      const config = devConfig({
        servers: [
          callback("docker", events, () => stopFails),
          {
            ...callback("cache", events, () => stopFails),
            start: async (ctx) => {
              events.push(event("start", "cache", ctx));
              throw new Error("cache start failed");
            },
          },
        ],
      });
      await expect(dev(fx, config, ["up"])).rejects.toThrow("cache start failed");
      expect(events.map(({ event, label }) => `${event} ${label}`)).toEqual([
        "start docker",
        "start cache",
        "stop docker",
      ]);
      if (!failStop) {
        expect(devEntries(fx)).toEqual([]);
        return;
      }
      expect(devEntries(fx)).toMatchObject([
        { name: "app", worktree: fx.repo, pids: {}, cleanupPending: true },
      ]);
      await expect(dev(fx, config, ["up"])).rejects.toThrow(WorkspaceError);
      stopFails = false;
      await dev(fx, config, ["down"]);
      expect(devEntries(fx)).toEqual([]);
      expect(events.filter((entry) => entry.event === "stop").map(({ label }) => label)).toEqual([
        "docker",
        "cache",
        "docker",
      ]);
    },
  );
});

describe("dev maximum duration", () => {
  it("records expiresAt in the sidecar and creates the watchdog log on a limited start, then removes it on an unlimited start", async () => {
    const fx = createKernelFixture();
    let maxDurationMinutes: number | undefined = 15;
    const config = devConfig({
      resolveStartSettings: () => ({ maxDurationMinutes }),
      servers: [readySpawn(fx.repo)],
    });
    const log = watchdogLogPath(join(fx.repo, ".data"));

    await dev(fx, config, ["up"]);
    const afterStart = Date.now();
    const [limited] = devEntries(fx);
    const [limitedState] = devStates(fx);
    ownProcess(limited.pids.app);
    expect("expiresAt" in limited).toBe(false);
    expect(limitedState?.expiresAt).toBeDefined();
    const expiresAt = limitedState?.expiresAt ?? "";
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(
      Date.parse(limited.startedAt) + 15 * 60_000,
    );
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(afterStart + 15 * 60_000);
    expect(existsSync(log)).toBe(true);
    expect(fx.output.join("\n")).toContain(expiresAt);

    fx.output.length = 0;
    await dev(fx, config, ["status"]);
    expect(fx.output.join("\n")).toContain(expiresAt);

    fx.output.length = 0;
    await dev(fx, config, ["list"]);
    expect(fx.output.join("\n")).toContain(`expiresAt=${expiresAt}`);

    await dev(fx, config, ["down"]);
    maxDurationMinutes = undefined;
    await dev(fx, config, ["up"]);
    const [unlimited] = devEntries(fx);
    ownProcess(unlimited.pids.app);
    expect(devStates(fx)).toEqual([]);
    expect(existsSync(log)).toBe(false);
    await dev(fx, config, ["down"]);
  });

  it("keeps startedAt at spawn time and computes expiresAt from readiness", async () => {
    const fx = createKernelFixture();
    const config = devConfig({
      resolveStartSettings: () => ({ maxDurationMinutes: 5 }),
      servers: [readySpawn(fx.repo, "sleep 0.25; echo READY; exec sleep 600")],
    });
    const launchedAt = Date.now();
    await dev(fx, config, ["up"]);
    const [entry] = devEntries(fx);
    const [state] = devStates(fx);
    ownProcess(entry.pids.app);
    const startedMs = Date.parse(entry.startedAt);
    const expiresMs = Date.parse(state?.expiresAt ?? "");
    expect(startedMs - launchedAt).toBeLessThan(200);
    expect(expiresMs - startedMs).toBeGreaterThanOrEqual(5 * 60_000 + 200);
    await dev(fx, config, ["down"]);
  });

  it("fails and rolls back when launching the watchdog fails or it exits before acknowledging", async () => {
    for (const mode of ["missing-executable", "early-exit"] as const) {
      const fx = createKernelFixture();
      const pidFile = join(fx.root, "spawn.pid");
      const events: CallbackEvent[] = [];
      if (mode === "missing-executable") {
        fx.operation.invocation = {
          ...fx.operation.invocation,
          executable: join(fx.root, "missing-runtime"),
        };
      } else {
        const silentShim = join(fx.root, "silent-cli.mjs");
        writeFileSync(silentShim, "process.exit(1);\n");
        fx.operation.invocation = { ...fx.operation.invocation, entryPoint: silentShim };
      }
      const config = devConfig({
        recipe: MANIFEST_RECIPE,
        resolveStartSettings: () => ({ maxDurationMinutes: 10 }),
        servers: [
          callback("docker", events),
          readySpawn(fx.repo, `echo $$ > ${JSON.stringify(pidFile)}; echo READY; exec sleep 600`),
        ],
      });
      await expect(dev(fx, config, ["up"])).rejects.toThrow(WorkspaceError);
      const spawnedPid = Number(readFileSync(pidFile, "utf8").trim());
      ownProcess(spawnedPid);
      expect(isProcessAlive(spawnedPid)).toBe(false);
      expect(events.map(({ event, label }) => `${event} ${label}`)).toEqual([
        "start docker",
        "stop docker",
      ]);
      expect(devEntries(fx)).toEqual([]);
      expect(devStates(fx)).toEqual([]);
    }
  });

  it.each(["symlink", "hardlink"] as const)(
    "refuses a %s created at the watchdog log path and preserves its target",
    async (kind) => {
      const fx = createKernelFixture();
      const target = join(fx.root, "victim.txt");
      writeFileSync(target, "keep-me\n");
      const log = watchdogLogPath(join(fx.repo, ".data"));
      const events: CallbackEvent[] = [];
      const config = devConfig({
        recipe: MANIFEST_RECIPE,
        resolveStartSettings: () => ({ maxDurationMinutes: 10 }),
        servers: [
          {
            kind: "callback",
            name: "attacker",
            start: async () => {
              mkdirSync(join(fx.repo, ".data", "logs"), { recursive: true });
              if (kind === "symlink") symlinkSync(target, log);
              else linkSync(target, log);
            },
            stop: async () => {
              events.push({ event: "stop", label: "attacker", name: "", cwd: fx.repo, ports: {} });
            },
          },
          readySpawn(fx.repo),
        ],
      });
      await expect(dev(fx, config, ["up"])).rejects.toThrow(WorkspaceError);
      expect(readFileSync(target, "utf8")).toBe("keep-me\n");
      expect(devEntries(fx)).toEqual([]);
      expect(events).toHaveLength(1);
    },
  );

  it("rejects invalid maxDurationMinutes before claims without stranding startup ownership", async () => {
    const fx = createKernelFixture();
    let duration: number | undefined = Number.NaN;
    const config = devConfig({
      resolveStartSettings: () => ({ maxDurationMinutes: duration }),
      servers: [readySpawn(fx.repo)],
    });
    await expect(dev(fx, config, ["up"])).rejects.toThrow(ConfigError);

    duration = 10;
    await dev(fx, config, ["up"]);
    const [started] = devEntries(fx);
    ownProcess(started.pids.app);
    await dev(fx, config, ["down"]);
  });

  it("rejects maxDurationMinutes on non-manifest recipes with callback servers", async () => {
    const fx = createKernelFixture();
    const events: CallbackEvent[] = [];
    const config = devConfig({
      recipe: { kind: "defaults" },
      maxDurationMinutes: 10,
      servers: [callback("docker", events), readySpawn(fx.repo)],
    });
    await expect(dev(fx, config, ["up"])).rejects.toThrow(ConfigError);
    expect(events).toEqual([]);
    expect(devEntries(fx)).toEqual([]);
  });

  it("rejects reserved kernel log names case-insensitively on spawn start without blocking callbacks or dev down", async () => {
    const fx = createKernelFixture();
    for (const reserved of ["Workspace-Setup", "DEV-SERVER-WATCHDOG"]) {
      const spawnConfig = devConfig({
        servers: [{ ...readySpawn(fx.repo), name: reserved }],
      });
      await expect(dev(fx, spawnConfig, ["up"])).rejects.toThrow(ConfigError);
      await expect(dev(fx, spawnConfig, ["down"])).resolves.toBeUndefined();
    }

    const events: CallbackEvent[] = [];
    const callbackConfig = devConfig({
      servers: [callback("dev-server-watchdog", events), readySpawn(fx.repo)],
    });
    await dev(fx, callbackConfig, ["up"]);
    const [started] = devEntries(fx);
    ownProcess(started.pids.app);
    await dev(fx, callbackConfig, ["down"]);
    expect(events.map(({ event, label }) => `${event} ${label}`)).toEqual([
      "start dev-server-watchdog",
      "stop dev-server-watchdog",
    ]);
  });

  it("prevents concurrent dev down while expiry stop is in progress", async () => {
    const fx = createKernelFixture();
    let releaseStop!: () => void;
    const stopBlocked = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    let enteredStop!: () => void;
    const stopEntered = new Promise<void>((resolve) => {
      enteredStop = resolve;
    });
    let stopCalls = 0;
    const config = devConfig({
      servers: [
        {
          kind: "callback",
          name: "docker",
          start: async () => {},
          stop: async () => {
            ++stopCalls;
            enteredStop();
            await stopBlocked;
          },
        },
      ],
    });
    await dev(fx, config, ["setup"]);
    const pid = sleeper();
    const stored = { ...devEntry("app", fx.repo, pid), instanceId: "run-1" };
    writeDevEntries(fx, [stored]);
    writeDevStates(fx, [
      {
        worktree: stored.worktree,
        startedAt: stored.startedAt,
        instanceId: "run-1",
        expiresAt: "2020-01-01T00:00:00.000Z",
      },
    ]);

    const expirePromise = dev(fx, config, ["__expire", "--instance", "run-1"]);
    await stopEntered;
    await expect(dev(fx, config, ["down"])).rejects.toThrow(/stop already in progress/i);
    expect(stopCalls).toBe(1);
    expect(devEntries(fx)).toHaveLength(1);

    releaseStop();
    await expirePromise;
    expect(stopCalls).toBe(1);
    expect(devEntries(fx)).toEqual([]);
    expect(devStates(fx)).toEqual([]);
  });

  it("stops the spawn PID and callbacks and removes the entry when past its deadline", async () => {
    const fx = createKernelFixture();
    const events: CallbackEvent[] = [];
    const config = devConfig({ servers: [callback("docker", events), callback("cache", events)] });
    await dev(fx, config, ["setup"]);
    const pid = sleeper();
    const stored = { ...devEntry("app", fx.repo, pid), instanceId: "run-1" };
    writeDevEntries(fx, [stored]);
    writeDevStates(fx, [
      {
        worktree: stored.worktree,
        startedAt: stored.startedAt,
        instanceId: "run-1",
        expiresAt: "2020-01-01T00:00:00.000Z",
      },
    ]);
    await dev(fx, config, ["__expire", "--instance", "run-1"]);
    expect(isProcessAlive(pid)).toBe(false);
    expect(events.map(({ event, label }) => `${event} ${label}`)).toEqual([
      "stop cache",
      "stop docker",
    ]);
    expect(devEntries(fx)).toEqual([]);
    expect(devStates(fx)).toEqual([]);
  });

  it.each([
    ["another instanceId", { instanceId: "run-2" }, "2020-01-01T00:00:00.000Z"],
    [
      "an entry already cleanupPending",
      { instanceId: "run-1", cleanupPending: true as const },
      "2020-01-01T00:00:00.000Z",
    ],
    ["an entry without expiresAt", { instanceId: "run-1" }, undefined],
  ])("leaves the run untouched for %s", async (_label, patch, expiresAt) => {
    const fx = createKernelFixture();
    const events: CallbackEvent[] = [];
    const config = devConfig({ servers: [callback("docker", events)] });
    await dev(fx, config, ["setup"]);
    const pid = sleeper();
    const stored = { ...devEntry("app", fx.repo, pid), ...patch };
    writeDevEntries(fx, [stored]);
    if (expiresAt !== undefined) {
      writeDevStates(fx, [
        {
          worktree: stored.worktree,
          startedAt: stored.startedAt,
          instanceId: stored.instanceId,
          expiresAt,
        },
      ]);
    }
    await dev(fx, config, ["__expire", "--instance", "run-1"]);
    expect(isProcessAlive(pid)).toBe(true);
    expect(events).toEqual([]);
    expect(devEntries(fx)).toEqual([stored]);
  });

  it("returns without touching the entry when the PIDs are dead before the deadline", async () => {
    const fx = createKernelFixture();
    const events: CallbackEvent[] = [];
    const config = devConfig({ servers: [callback("docker", events)] });
    await dev(fx, config, ["setup"]);
    const stored = { ...devEntry("app", fx.repo, exitedPid()), instanceId: "run-1" };
    writeDevEntries(fx, [stored]);
    writeDevStates(fx, [
      {
        worktree: stored.worktree,
        startedAt: stored.startedAt,
        instanceId: "run-1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    ]);
    await dev(fx, config, ["__expire", "--instance", "run-1"]);
    expect(events).toEqual([]);
    expect(devEntries(fx)).toEqual([stored]);
  });

  it("rejects when a callback stop fails, keeps cleanupPending, and lets dev down clear it", async () => {
    const fx = createKernelFixture();
    const events: CallbackEvent[] = [];
    let stopFails = true;
    const config = devConfig({ servers: [callback("docker", events, () => stopFails)] });
    await dev(fx, config, ["setup"]);
    const pid = sleeper();
    const stored = { ...devEntry("app", fx.repo, pid), instanceId: "run-1" };
    writeDevEntries(fx, [stored]);
    writeDevStates(fx, [
      {
        worktree: stored.worktree,
        startedAt: stored.startedAt,
        instanceId: "run-1",
        expiresAt: "2020-01-01T00:00:00.000Z",
      },
    ]);
    await expect(dev(fx, config, ["__expire", "--instance", "run-1"])).rejects.toThrow(
      "docker stop failed",
    );
    expect(isProcessAlive(pid)).toBe(false);
    expect(devEntries(fx)).toMatchObject([{ instanceId: "run-1", cleanupPending: true }]);
    stopFails = false;
    await dev(fx, config, ["down"]);
    expect(devEntries(fx)).toEqual([]);
    expect(devStates(fx)).toEqual([]);
  });
});

function readySpawn(cwd: string, script = "echo READY; exec sleep 600"): SpawnServer {
  return {
    kind: "spawn",
    name: "app",
    exec: { command: "sh", args: ["-c", script], cwd },
    detectReady: (log) => log.includes("READY"),
  };
}

function devConfig(overrides: Partial<DevServerConfig> = {}): DevServerConfig {
  return { recipe: { kind: "defaults" }, runtimeDir: ".data", servers: [], ...overrides };
}

function dev(
  fx: KernelFixture,
  config: DevServerConfig,
  args: string[],
  cwd = fx.repo,
): Promise<void> {
  return runDevServer(config, { ...fx.operation, cwd, command: parseDevArgs(args) });
}

function callback(
  label: string,
  events: CallbackEvent[],
  stopFails: () => boolean = () => false,
): CallbackServer {
  return {
    kind: "callback",
    name: label,
    start: async (ctx) => {
      events.push(event("start", label, ctx));
    },
    stop: async (ctx) => {
      events.push(event("stop", label, ctx));
      if (stopFails()) throw new Error(`${label} stop failed`);
    },
  };
}

function event(
  kind: CallbackEvent["event"],
  label: string,
  ctx: { name: string; cwd: string; ports: Record<string, number> },
): CallbackEvent {
  return { event: kind, label, name: ctx.name, cwd: ctx.cwd, ports: ctx.ports };
}
