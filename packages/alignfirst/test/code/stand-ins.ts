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

// Writes `<base>/bin/pi`, the `piRpcScript` fake, which records its arguments and its first prompt.
export function installFakePi(base: string, sessionId: string, runs: object[][]): FakeAgent {
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  const recordFile = join(bin, "pi-received.json");
  writeFileSync(
    join(bin, "pi"),
    `#!${process.execPath}\n${piRpcScript(sessionId, runs, recordFile)}`,
    { mode: 0o755 },
  );
  return {
    path: `${bin}:${process.env.PATH ?? ""}`,
    received: () => JSON.parse(readFileSync(recordFile, "utf8")),
  };
}

// The source of a Node fake Pi in RPC mode. It answers `get_state` with `sessionId`, and the n-th
// prompt with a successful response followed by the events of `runs[n]`, the last run repeating; a
// run that starts with a response replaces the successful one. It exits once stdin ends. With
// `recordFile`, it writes its arguments and its first prompt there, as JSON.
export function piRpcScript(
  sessionId: string | undefined,
  runs: object[][],
  recordFile?: string,
): string {
  return `
const fs = require("node:fs");
const state = ${JSON.stringify(sessionId === undefined ? {} : { sessionId })};
const runs = ${JSON.stringify(runs)};
const recordFile = ${JSON.stringify(recordFile ?? null)};
const emit = (record) => process.stdout.write(JSON.stringify(record) + "\\n");
let prompts = 0;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  const lines = (buffer + chunk).split("\\n");
  buffer = lines.pop();
  for (const line of lines) {
    const command = JSON.parse(line);
    const response = { id: command.id, type: "response", command: command.type, success: true };
    if (command.type === "get_state") emit({ ...response, data: state });
    if (command.type !== "prompt") continue;
    if (prompts === 0 && recordFile !== null)
      fs.writeFileSync(recordFile, JSON.stringify({ args: process.argv.slice(2), prompt: command.message }));
    const run = runs[Math.min(prompts++, runs.length - 1)];
    if (run[0]?.type !== "response") emit({ ...response, data: { disposition: "started" } });
    for (const event of run) emit(event);
  }
});
`;
}

export const CLAUDE_LIMIT = "You've hit your 5-hour limit · resets 3pm (Europe/Paris)";
export const CLAUDE_LIMIT_RESETS_AT = "2026-12-24T14:00:00.000Z";

// The stream of a run that a usage limit refuses. It is built from the transcript that Claude Code
// 2.1.358 kept of a refused request, and from the `rate_limit_event` of a live stream, whose status
// was `allowed`. No refused stream was captured.
export function refusedClaudeStream(sessionId: string): object[] {
  return [
    { type: "system", subtype: "init", session_id: sessionId },
    {
      type: "assistant",
      error: "rate_limit",
      session_id: sessionId,
      message: { model: "<synthetic>", content: [{ type: "text", text: CLAUDE_LIMIT }] },
    },
    {
      type: "rate_limit_event",
      session_id: sessionId,
      rate_limit_info: {
        status: "rejected",
        resetsAt: Date.parse(CLAUDE_LIMIT_RESETS_AT) / 1000,
        rateLimitType: "five_hour",
        overageStatus: "rejected",
        overageDisabledReason: "org_level_disabled",
        isUsingOverage: false,
      },
    },
    { type: "result", is_error: true, result: CLAUDE_LIMIT, session_id: sessionId },
  ];
}

// Shell lines printing each value as one JSON line on stdout.
export function printJsonLines(...values: object[]): string {
  return values.map((value) => `printf '%s\\n' ${quote(JSON.stringify(value))}`).join("\n");
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
