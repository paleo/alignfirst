import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveWorkspaceStorage } from "../src/storage.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "workspace-storage-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("addresses canonical targets independently without creating storage or truncating their identity", () => {
  const main = join(root, "main");
  const target = join(root, "one", "a checkout");
  const other = join(root, "two", "a checkout");
  const companion = join(root, "companion");
  mkdirSync(main);
  mkdirSync(join(root, "one"));
  symlinkSync(join(root, "one"), join(root, "alias"));
  const selection = { in: "companion" as const, mainWorktree: main, companionDir: companion };
  const storage = resolveWorkspaceStorage(selection, target);
  const digest = createHash("sha256").update(target).digest("hex");
  expect(storage.registryDir).toBe(join(companion, ".data/workspace-registry"));
  expect(storage.runtimeDir).toBe(join(companion, ".data/worktrees", `a_checkout-${digest}`));
  expect(resolveWorkspaceStorage(selection, join(root, "alias", "a checkout"))).toEqual(storage);
  expect(resolveWorkspaceStorage(selection, other).runtimeDir).not.toBe(storage.runtimeDir);
  expect(resolveWorkspaceStorage(selection, other).registryDir).toBe(storage.registryDir);
  expect(resolveWorkspaceStorage({ ...selection, in: "project" }, target)).toMatchObject({
    registryDir: join(main, ".data/workspace-registry"),
    runtimeDir: join(target, ".data"),
  });
  expect(existsSync(companion)).toBe(false);
  expect(existsSync(join(main, ".data"))).toBe(false);
});

describe("legacy mode", () => {
  it.each([
    { placement: "project", registries: [".local-wt"], expected: ".local-wt" },
    { placement: "project", registries: [".local-wt", ".data"], expected: ".data" },
    { placement: "project", registries: [], expected: ".data" },
    { placement: "companion", registries: [".local-wt"], expected: ".local-wt" },
    { placement: "companion", registries: [".local-wt", ".data"], expected: ".data" },
    { placement: "companion", registries: [], expected: ".data" },
  ] as const)(
    "uses $expected in $placement placement when the base holds the registries $registries",
    ({ placement, registries, expected }) => {
      const main = join(root, "main");
      const companion = join(root, "companion");
      mkdirSync(main);
      const base = placement === "project" ? main : companion;
      for (const name of registries)
        mkdirSync(join(base, name, "workspace-registry"), { recursive: true });
      const storage = resolveWorkspaceStorage(
        { in: placement, mainWorktree: main, companionDir: companion },
        main,
      );
      expect(storage.runtimeDirName).toBe(expected);
      expect(storage.registryDir).toBe(join(base, expected, "workspace-registry"));
    },
  );

  it("places a linked worktree's runtime by its main worktree's registry", () => {
    const main = join(root, "main");
    const linked = join(root, "linked");
    mkdirSync(join(main, ".local-wt/workspace-registry"), { recursive: true });
    mkdirSync(join(linked, ".data/workspace-registry"), { recursive: true });
    const storage = resolveWorkspaceStorage({ in: "project", mainWorktree: main }, linked);
    expect(storage.runtimeDir).toBe(join(linked, ".local-wt"));
    expect(storage.registryDir).toBe(join(main, ".local-wt/workspace-registry"));
  });
});
