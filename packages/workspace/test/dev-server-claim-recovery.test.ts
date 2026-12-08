import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const failOnceFor = { suffix: undefined as string | undefined };

vi.mock("../src/registry-storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/registry-storage.js")>();
  return {
    ...actual,
    writeRegistry: (path: string, data: unknown, schema: object, mainWorktree: string): void => {
      if (failOnceFor.suffix !== undefined && path.endsWith(failOnceFor.suffix)) {
        failOnceFor.suffix = undefined;
        throw new Error(`transient write failure for ${path}`);
      }
      actual.writeRegistry(path, data, schema, mainWorktree);
    },
  };
});

import { readDevServerStates } from "../src/dev-run-state.js";
import {
  claimDevServerStop,
  completeDevServerCleanup,
  readDevServers,
  registerDevServer,
  type DevServerEntry,
} from "../src/dev-servers-registry.js";
import { writeWorkspaces } from "../src/workspaces.js";

describe("claimDevServerStop write failure recovery", () => {
  let mainWorktree: string;
  const registryDir = ".local/_workspace-registry";

  beforeEach(() => {
    mainWorktree = mkdtempSync(join(tmpdir(), "wt-claim-recovery-"));
    writeWorkspaces(mainWorktree, registryDir, { workspaces: {} });
    failOnceFor.suffix = undefined;
  });

  afterEach(() => {
    failOnceFor.suffix = undefined;
    rmSync(mainWorktree, { recursive: true, force: true });
  });

  it.each(["dev-server-state.json", "dev-servers.json"])(
    "keeps an expiry claim retryable after a transient write failure on %s",
    async (failingFile) => {
      const run: DevServerEntry = {
        name: "app",
        worktree: join(mainWorktree, "wt-app"),
        pids: { app: process.pid },
        startedAt: "2026-05-10T00:00:00.000Z",
        instanceId: "run-1",
      };
      const expiresAt = "2026-05-10T01:00:00.000Z";
      await registerDevServer(mainWorktree, registryDir, run, undefined, expiresAt);

      failOnceFor.suffix = failingFile;
      await expect(
        claimDevServerStop(mainWorktree, registryDir, run.worktree, { instanceId: "run-1" }),
      ).rejects.toThrow("transient write failure");

      expect(readDevServers(mainWorktree, registryDir).servers).toEqual([run]);
      expect(readDevServerStates(mainWorktree, registryDir).runs).toEqual([
        { worktree: run.worktree, startedAt: run.startedAt, instanceId: "run-1", expiresAt },
      ]);

      const retry = await claimDevServerStop(mainWorktree, registryDir, run.worktree, {
        instanceId: "run-1",
      });
      expect(retry.kind).toBe("claimed");
      if (retry.kind !== "claimed") throw new Error("expected retry claim");
      await completeDevServerCleanup(
        mainWorktree,
        registryDir,
        run.worktree,
        run.startedAt,
        "run-1",
        retry.claim,
      );
      expect(readDevServers(mainWorktree, registryDir).servers).toEqual([]);
      expect(readDevServerStates(mainWorktree, registryDir).runs).toEqual([]);
    },
  );
});
