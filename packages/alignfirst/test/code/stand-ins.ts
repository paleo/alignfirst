import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ConfigReport } from "../../src/commands/config.js";
import type { ItemLocation, ItemName, ItemSetting } from "../../src/project-layout.js";

const ITEM_FILES: Record<ItemName, string> = {
  alignfirst: "alignfirst.json",
  ".alignfirst-instructions": ".alignfirst-instructions",
  assistantInstructionsFile: "ASSISTANTS.md",
  workspaceRuntime: ".data",
  docs: "docs",
  ".plans": ".plans",
  _sessions: ".plans",
};

export interface ReportOptions {
  companion?: { dir: string; items: Partial<Record<ItemName, "project" | "companion">> };
  assistant?: { profile: string };
}

// The report of `alignfirst config --json` for a project without `alignfirst.json`, as data for the
// functions that consume one. `_sessions` follows `.plans` unless the companion items place it.
export function buildReport(project: string, options: ReportOptions = {}): ConfigReport {
  const { companion } = options;
  const placement = (item: ItemName) =>
    companion?.items[item] ?? (item === "_sessions" ? companion?.items[".plans"] : undefined);
  const location = (item: ItemName): ItemLocation => {
    const inCompanion = companion !== undefined && placement(item) === "companion";
    const dir = inCompanion ? companion.dir : project;
    return {
      path: join(dir, ITEM_FILES[item]),
      in: inCompanion ? "companion" : "project",
      exists: false,
    };
  };
  return {
    source: null,
    workspace: {
      location: location("alignfirst"),
      registryDir: join(project, ".data", "workspace-registry"),
      runtimeDir: join(project, ".data"),
      schemaVersion: null,
      portRange: null,
      hasDevServer: false,
    },
    config: null,
    companion:
      companion === undefined
        ? null
        : {
            dir: companion.dir,
            exists: false,
            key: project,
            defaultLocation: "auto",
            items: itemRecord((item): ItemSetting => companion.items[item] ?? "auto"),
          },
    assistant: options.assistant ?? null,
    locations: itemRecord(location),
    selectionOrigins: itemRecord((item) =>
      companion?.items[item] === undefined ? "builtin" : "item",
    ),
  };
}

function itemRecord<T>(value: (item: ItemName) => T): Record<ItemName, T> {
  return {
    alignfirst: value("alignfirst"),
    ".alignfirst-instructions": value(".alignfirst-instructions"),
    assistantInstructionsFile: value("assistantInstructionsFile"),
    workspaceRuntime: value("workspaceRuntime"),
    docs: value("docs"),
    ".plans": value(".plans"),
    _sessions: value("_sessions"),
  };
}

export interface FakeAgent {
  // PATH with the fake first.
  path: string;
  received(): { prompt: string; args: string[] };
}

// Writes `<base>/bin/<name>`, a POSIX shell fake agent that records its stdin prompt and its
// arguments, one per line, then runs the shell `body`.
export function installFakeAgent(base: string, name: string, body: string): FakeAgent {
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  const promptFile = join(bin, `${name}-prompt.txt`);
  const argsFile = join(bin, `${name}-args.txt`);
  writeFileSync(
    join(bin, name),
    `#!/bin/sh
cat > ${quote(promptFile)}
for arg in "$@"; do printf '%s\\n' "$arg"; done > ${quote(argsFile)}
${body}
`,
    { mode: 0o755 },
  );
  return {
    path: `${bin}:${process.env.PATH ?? ""}`,
    received: () => ({
      prompt: readFileSync(promptFile, "utf8"),
      args: readFileSync(argsFile, "utf8").split("\n").slice(0, -1),
    }),
  };
}

// Shell lines printing each value as one JSON line on stdout.
export function printJsonLines(...values: object[]): string {
  return values.map((value) => `printf '%s\\n' ${quote(JSON.stringify(value))}`).join("\n");
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
