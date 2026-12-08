import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { WorkspaceError } from "../src/errors.js";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readDevServerStates, writeDevServerStates } from "../src/dev-run-state.js";
import {
  assertNoPendingCleanup,
  claimDevServerStop,
  completeDevServerCleanup,
  devServersFilePath,
  findOwnEntry,
  liveDevServers,
  markDevServerCleanupPending,
  pruneAndPersist,
  registerDevServer,
  releaseDevServerStopClaim,
  stopAllRegistered,
  evictOldest,
  liveWorktrees,
  pruneDeadServers,
  readDevServers,
  writeDevServers,
  type DevServerEntry,
} from "../src/dev-servers-registry.js";

import { claimStartup, releaseStartup } from "../src/startup-ownership.js";
import { writeWorkspaces } from "../src/workspaces.js";

function entry(
  name: string,
  pids: Record<string, number>,
  startedAt = "2026-05-10T00:00:00.000Z",
): DevServerEntry {
  return {
    name,
    worktree: `/tmp/wt-${name}`,
    pids,
    startedAt,
  };
}

describe("pruneDeadServers", () => {
  const isAlive = (pid: number) => pid % 2 === 0; // even = alive, odd = dead

  it("prunes all-dead groups and retains any-live groups in their original order", () => {
    const mixed = entry("z", { main: 1, helper: 2 });
    const live = entry("a", { main: 4 });
    const data = {
      servers: [
        entry("dead-first", { main: 1, helper: 3 }),
        mixed,
        entry("dead-middle", { main: 5 }),
        live,
        entry("dead-last", { main: 7, helper: 9 }),
      ],
    };
    expect(pruneDeadServers(data, isAlive).servers).toEqual([mixed, live]);
  });

  it("retains dead cleanup targets without counting them as live", () => {
    const dead = { ...entry("dead", { app: 1 }), cleanupPending: true } as const;
    const live = { ...entry("live", { app: 2 }), cleanupPending: true } as const;
    const data = { servers: [dead, live] };
    expect(pruneDeadServers(data, isAlive).servers).toEqual([dead, live]);
    expect(liveDevServers(data, isAlive)).toEqual([live]);
    expect(liveWorktrees(data, isAlive)).toEqual(new Set([live.worktree]));
  });
});

describe("liveWorktrees", () => {
  const isAlive = (pid: number) => pid % 2 === 0; // even = alive, odd = dead

  it("returns only resolved worktrees with a live PID", () => {
    const data = {
      servers: [
        entry("a", { main: 1, helper: 3 }), // all dead
        entry("b", { main: 2 }), // live
        entry("c", { main: 1, helper: 4 }), // one live
      ],
    };
    expect(liveWorktrees(data, isAlive)).toEqual(new Set(["/tmp/wt-b", "/tmp/wt-c"]));
  });
});

describe("evictOldest", () => {
  let mainWorktree: string;
  const registryDir = ".local/_workspace-registry";
  const isAlive = () => true;
  const stopTarget = async () => {};

  beforeEach(() => {
    mainWorktree = mkdtempSync(join(tmpdir(), "wt-env-test-"));
    writeWorkspaces(mainWorktree, registryDir, { workspaces: {} });
  });

  afterEach(() => {
    rmSync(mainWorktree, { recursive: true, force: true });
  });

  it("rejects an unsupported dev version without overwriting bytes", async () => {
    mkdirSync(join(mainWorktree, registryDir), { recursive: true });
    const path = devServersFilePath(mainWorktree, registryDir);
    const before = JSON.stringify({ version: 2, servers: [entry("old", { app: 1 })] });
    writeFileSync(path, before);
    expect(() => readDevServers(mainWorktree, registryDir)).toThrow(WorkspaceError);
    await expect(
      registerDevServer(mainWorktree, registryDir, entry("new", { app: process.pid })),
    ).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("marks fresh unpruned dead state and creates pre-registration rollback identities", async () => {
    const old = entry("dead", { app: 99999999 });
    writeDevServers(mainWorktree, registryDir, { servers: [old] });
    await markDevServerCleanupPending(mainWorktree, registryDir, old.worktree);
    const rollback = entry("rollback", {});
    await markDevServerCleanupPending(mainWorktree, registryDir, rollback.worktree, rollback);
    await pruneAndPersist(mainWorktree, registryDir, () => false);
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([
      { ...old, cleanupPending: true },
      { ...rollback, cleanupPending: true },
    ]);
    expect(findOwnEntry(mainWorktree, registryDir, old.worktree)?.name).toBe(old.name);
    expect(() => assertNoPendingCleanup(mainWorktree, registryDir, old.worktree)).toThrow(
      WorkspaceError,
    );
    await expect(registerDevServer(mainWorktree, registryDir, old)).rejects.toThrow(WorkspaceError);
    await completeDevServerCleanup(mainWorktree, registryDir, old.worktree);
    expect(findOwnEntry(mainWorktree, registryDir, rollback.worktree)?.cleanupPending).toBe(true);
    expect(
      JSON.parse(readFileSync(devServersFilePath(mainWorktree, registryDir), "utf8")).version,
    ).toBe(1);
    expect(readdirSync(join(mainWorktree, registryDir))).toEqual([
      "dev-servers.json",
      "workspaces.json",
    ]);
  });

  it("keeps a slow live startup exclusive without retaining the registry lock", async () => {
    const worktree = join(mainWorktree, "target");
    const owner = await claimStartup(mainWorktree, registryDir, worktree);
    const path = join(mainWorktree, registryDir, "dev-startups.json");
    utimesSync(path, new Date(0), new Date(0));
    await expect(claimStartup(mainWorktree, registryDir, worktree)).rejects.toThrow(WorkspaceError);
    const sibling = entry("sibling", { app: process.pid });
    await registerDevServer(mainWorktree, registryDir, sibling);
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([sibling]);
    await releaseStartup(mainWorktree, registryDir, owner);
    const replacement = await claimStartup(mainWorktree, registryDir, worktree);
    expect(replacement.id).not.toBe(owner.id);
    await releaseStartup(mainWorktree, registryDir, replacement);
  });

  it("reclaims a dead owner but rejects its stale publication, rollback and release", async () => {
    const worktree = join(mainWorktree, "target");
    const exited = spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
    expect(exited.status).toBe(0);
    const deadOwner = { worktree, id: "abandoned", pid: Number(exited.stdout.trim()) };
    mkdirSync(join(mainWorktree, registryDir), { recursive: true });
    writeFileSync(
      join(mainWorktree, registryDir, "dev-startups.json"),
      JSON.stringify({ version: 1, owners: [deadOwner] }),
    );
    const owner = await claimStartup(mainWorktree, registryDir, worktree);
    const winner = {
      ...entry("target", { app: process.pid }),
      worktree,
      instanceId: owner.id,
    };
    await registerDevServer(mainWorktree, registryDir, winner, owner);
    await releaseStartup(mainWorktree, registryDir, deadOwner);
    await expect(claimStartup(mainWorktree, registryDir, worktree)).rejects.toThrow(WorkspaceError);
    const stale = { ...winner, instanceId: deadOwner.id };
    await expect(registerDevServer(mainWorktree, registryDir, stale, deadOwner)).rejects.toThrow(
      WorkspaceError,
    );
    await expect(
      markDevServerCleanupPending(mainWorktree, registryDir, worktree, stale, deadOwner),
    ).rejects.toThrow(WorkspaceError);
    expect(
      await markDevServerCleanupPending(mainWorktree, registryDir, worktree, stale),
    ).toBeUndefined();
    await completeDevServerCleanup(
      mainWorktree,
      registryDir,
      worktree,
      winner.startedAt,
      deadOwner.id,
    );
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([winner]);
    await releaseStartup(mainWorktree, registryDir, owner);
  });

  it.each(["eviction", "downAll"] as const)(
    "%s releases only captured paths and retains a child-created sibling",
    async (caller) => {
      const victim: DevServerEntry =
        caller === "eviction"
          ? entry("victim", { app: 2 })
          : { ...entry("victim", {}), cleanupPending: true };
      const sibling = entry("sibling", { app: process.pid });
      writeDevServers(mainWorktree, registryDir, { servers: [victim] });
      const childStop = async () => {
        if (caller === "eviction")
          await completeDevServerCleanup(mainWorktree, registryDir, victim.worktree);
        await registerDevServer(mainWorktree, registryDir, sibling);
      };
      if (caller === "eviction")
        await evictOldest({ mainWorktree, registryDir, count: 1, isAlive, stopTarget: childStop });
      else await stopAllRegistered({ mainWorktree, registryDir, stopTarget: childStop });
      expect(readDevServers(mainWorktree, registryDir).servers).toEqual([sibling]);
    },
  );

  it("evicts the oldest entries by startedAt", async () => {
    writeDevServers(mainWorktree, registryDir, {
      servers: [
        entry("b", { main: 2 }, "2026-05-10T02:00:00.000Z"),
        entry("a", { main: 4 }, "2026-05-10T00:00:00.000Z"),
        entry("c", { main: 6 }, "2026-05-10T01:00:00.000Z"),
      ],
    });
    const evicted = await evictOldest({
      mainWorktree,
      registryDir,
      count: 2,
      stopTarget,
      isAlive,
    });
    expect(evicted.map((e) => e.name)).toEqual(["a", "c"]);
    const remaining = readDevServers(mainWorktree, registryDir).servers.map((e) => e.name);
    expect(remaining).toEqual(["b"]);
  });

  it("aggregates stop-all failures, retains failed targets and still stops siblings", async () => {
    const victims = [entry("failed", {}), entry("sibling", {})].map((entry) => ({
      ...entry,
      cleanupPending: true as const,
    }));
    writeDevServers(mainWorktree, registryDir, { servers: victims });
    const seen: string[] = [];
    await expect(
      stopAllRegistered({
        mainWorktree,
        registryDir,
        stopTarget: async (target) => {
          seen.push(target.name);
          if (target.name === "failed") throw new Error("stop failed");
        },
      }),
    ).rejects.toThrow("stop failed");
    expect(seen).toEqual(["failed", "sibling"]);
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([victims[0]]);
  });

  it("stores expiresAt and live stop ownership in dev-server-state.json without altering dev-servers.json", async () => {
    const run: DevServerEntry = { ...entry("app", { app: process.pid }), instanceId: "run-1" };
    const expiresAt = "2026-05-10T01:00:00.000Z";
    await registerDevServer(mainWorktree, registryDir, run, undefined, expiresAt);

    const rawDevServers = JSON.parse(
      readFileSync(devServersFilePath(mainWorktree, registryDir), "utf8"),
    );
    expect(rawDevServers).toEqual({ version: 1, servers: [run] });
    expect(readDevServerStates(mainWorktree, registryDir).runs).toEqual([
      { worktree: run.worktree, startedAt: run.startedAt, instanceId: "run-1", expiresAt },
    ]);

    expect(
      await claimDevServerStop(mainWorktree, registryDir, run.worktree, { instanceId: "other" }),
    ).toEqual({ kind: "none" });
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([run]);

    const claimed = await claimDevServerStop(mainWorktree, registryDir, run.worktree, {
      instanceId: "run-1",
    });
    expect(claimed.kind).toBe("claimed");
    if (claimed.kind !== "claimed") throw new Error("expected claim");
    expect(claimed.entry).toEqual({ ...run, cleanupPending: true });
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([
      { ...run, cleanupPending: true },
    ]);

    expect(
      await claimDevServerStop(mainWorktree, registryDir, run.worktree, { instanceId: "run-1" }),
    ).toEqual({ kind: "none" });
    expect(await claimDevServerStop(mainWorktree, registryDir, run.worktree)).toEqual({
      kind: "busy",
      entry: { ...run, cleanupPending: true },
    });
    await expect(
      markDevServerCleanupPending(mainWorktree, registryDir, run.worktree),
    ).rejects.toThrow(WorkspaceError);
    await expect(
      completeDevServerCleanup(mainWorktree, registryDir, run.worktree, run.startedAt, "run-1"),
    ).rejects.toThrow(WorkspaceError);

    await releaseDevServerStopClaim(mainWorktree, registryDir, claimed.claim);
    expect(readDevServerStates(mainWorktree, registryDir).runs).toEqual([
      { worktree: run.worktree, startedAt: run.startedAt, instanceId: "run-1", expiresAt },
    ]);

    const manual = await claimDevServerStop(mainWorktree, registryDir, run.worktree);
    expect(manual.kind).toBe("claimed");
    if (manual.kind !== "claimed") throw new Error("expected manual reclaim");
    await completeDevServerCleanup(
      mainWorktree,
      registryDir,
      run.worktree,
      run.startedAt,
      "run-1",
      manual.claim,
    );
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([]);
    expect(readDevServerStates(mainWorktree, registryDir).runs).toEqual([]);
  });

  it("reclaims a dead stopOwner on manual retry", async () => {
    const run: DevServerEntry = {
      ...entry("app", { app: 2 }),
      instanceId: "run-1",
      cleanupPending: true,
    };
    const exited = spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
    expect(exited.status).toBe(0);
    writeDevServers(mainWorktree, registryDir, { servers: [run] });
    writeDevServerStates(mainWorktree, registryDir, {
      runs: [
        {
          worktree: run.worktree,
          startedAt: run.startedAt,
          instanceId: "run-1",
          stopOwner: { pid: Number(exited.stdout.trim()), token: "dead-token" },
        },
      ],
    });
    const reclaimed = await claimDevServerStop(mainWorktree, registryDir, run.worktree);
    expect(reclaimed.kind).toBe("claimed");
    if (reclaimed.kind !== "claimed") throw new Error("expected dead owner reclaim");
    await completeDevServerCleanup(
      mainWorktree,
      registryDir,
      run.worktree,
      run.startedAt,
      "run-1",
      reclaimed.claim,
    );
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([]);
  });

  it("ignores an uncommitted stopOwner left without cleanupPending on retry", async () => {
    const run: DevServerEntry = { ...entry("app", { app: process.pid }), instanceId: "run-1" };
    writeDevServers(mainWorktree, registryDir, { servers: [run] });
    writeDevServerStates(mainWorktree, registryDir, {
      runs: [
        {
          worktree: run.worktree,
          startedAt: run.startedAt,
          instanceId: "run-1",
          expiresAt: "2026-05-10T01:00:00.000Z",
          stopOwner: { pid: process.pid, token: "uncommitted" },
        },
      ],
    });
    const claimed = await claimDevServerStop(mainWorktree, registryDir, run.worktree, {
      instanceId: "run-1",
    });
    expect(claimed.kind).toBe("claimed");
    if (claimed.kind !== "claimed") throw new Error("expected retry claim");
    await completeDevServerCleanup(
      mainWorktree,
      registryDir,
      run.worktree,
      run.startedAt,
      "run-1",
      claimed.claim,
    );
    expect(readDevServers(mainWorktree, registryDir).servers).toEqual([]);
  });
});
