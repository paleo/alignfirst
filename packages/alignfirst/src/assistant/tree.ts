import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

import { type ActivityRecord, listActivity } from "../activity.js";
import { resolveCallerIdentity } from "../caller-identity.js";
import type { CommandContext } from "../context.js";
import { listWatches } from "../watch/watch-store.js";

// The caller, with the agents and watches it owns and the assistants it started.
export interface TreeRoot {
  // The caller identity key; null for a caller without identity, such as a terminal.
  owner: string | null;
  agents: AgentRun[];
  watches: number;
  // A `watch next` of the owner runs.
  waiting: boolean;
  assistants: AssistantNode[];
}

export interface AssistantNode {
  assistantId: string;
  // Its caller identity key: the owner of its agents, its watches and the assistants it started.
  key: string;
  ticket: string | null;
  cwd: string;
  sessionFile: string | null;
  startedAt: string;
  runningSeconds: number;
  // The resident memory of its CLI process and every descendant; null when `ps` failed.
  memoryBytes: number | null;
  agents: AgentRun[];
  watches: number;
  waiting: boolean;
  assistants: AssistantNode[];
}

export interface AgentRun {
  ticket: string | null;
  cwd: string;
  sessionFile: string | null;
  startedAt: string;
}

export interface TreeInput {
  // The caller identity key, null without identity. `all` ignores it.
  caller: string | null;
  // One tree per top-level owner of the machine.
  all: boolean;
  // The live records of the registry.
  activity: ActivityRecord[];
  // The number of stored watches of an owner.
  watchCount(owner: string): number;
  // The output of `ps -A -o pid=,ppid=,rss=`, or undefined when it failed.
  processTable: string | undefined;
  now: Date;
}

interface ProcessTable {
  // KiB per pid.
  rss: Map<number, number>;
  children: Map<number, number[]>;
}

export function runAssistantTree(ctx: CommandContext, args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    strict: true,
  });
  const activity = listActivity(ctx.home);
  const trees = buildAssistantTrees({
    caller: resolveCallerIdentity(ctx.env)?.key ?? null,
    all: values.all,
    activity,
    watchCount: (owner) => listWatches(ctx.home, owner).length,
    processTable: activity.some(({ kind }) => kind === "assistant")
      ? readProcessTable()
      : undefined,
    now: new Date(),
  });
  if (values.json) {
    const data = values.all ? trees : trees[0];
    ctx.stdout.write(`${JSON.stringify(data, undefined, 2)}\n`);
  } else {
    ctx.stdout.write(renderTrees(trees));
  }
  return 0;
}

function readProcessTable(): string | undefined {
  try {
    return execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return;
  }
}

export function buildAssistantTrees(input: TreeInput): TreeRoot[] {
  const owners = input.all ? topLevelOwners(input.activity) : [input.caller];
  const processes =
    input.processTable === undefined ? undefined : parseProcessTable(input.processTable);
  return owners.map((owner) => ({
    owner,
    ...ownedBy(owner, input),
    assistants: childAssistants(owner, input, processes, new Set()),
  }));
}

// Every owner that is not a live assistant: the sessions and terminals that started the others.
function topLevelOwners(activity: ActivityRecord[]): (string | null)[] {
  const assistants = new Set(
    activity.flatMap(({ kind, assistantId }) =>
      kind === "assistant" && assistantId !== null ? [assistantKey(assistantId)] : [],
    ),
  );
  const owners = new Set(activity.map(({ owner }) => owner));
  const named = [...owners].filter((owner) => owner !== null && !assistants.has(owner)).sort();
  return owners.has(null) ? [...named, null] : named;
}

function assistantKey(assistantId: string): string {
  return `assistant:${assistantId}`;
}

interface Owned {
  agents: AgentRun[];
  watches: number;
  waiting: boolean;
}

function ownedBy(owner: string | null, input: TreeInput): Owned {
  const owned = input.activity.filter((record) => record.owner === owner);
  return {
    agents: owned
      .filter(({ kind }) => kind === "agent")
      .map(({ ticket, cwd, sessionFile, startedAt }) => ({ ticket, cwd, sessionFile, startedAt })),
    watches: owner === null ? 0 : input.watchCount(owner),
    waiting: owned.some(({ kind }) => kind === "watch"),
  };
}

// `visited` guards against a cycle of hand-written records.
function childAssistants(
  owner: string | null,
  input: TreeInput,
  processes: ProcessTable | undefined,
  visited: Set<string>,
): AssistantNode[] {
  const nodes: AssistantNode[] = [];
  for (const record of input.activity) {
    if (record.kind !== "assistant" || record.owner !== owner || record.assistantId === null)
      continue;
    const key = assistantKey(record.assistantId);
    if (visited.has(key)) continue;
    visited.add(key);
    nodes.push({
      assistantId: record.assistantId,
      key,
      ticket: record.ticket,
      cwd: record.cwd,
      sessionFile: record.sessionFile,
      startedAt: record.startedAt,
      runningSeconds: runningSeconds(record.startedAt, input.now),
      memoryBytes: processes === undefined ? null : treeMemory(record.pid, processes),
      ...ownedBy(key, input),
      assistants: childAssistants(key, input, processes, visited),
    });
  }
  return nodes;
}

function runningSeconds(startedAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / 1000));
}

function parseProcessTable(text: string): ProcessTable {
  const table: ProcessTable = { rss: new Map(), children: new Map() };
  for (const line of text.split("\n")) {
    const [pid, ppid, rss] = line.trim().split(/\s+/).map(Number);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(rss))
      continue;
    table.rss.set(pid, rss);
    const siblings = table.children.get(ppid);
    if (siblings === undefined) table.children.set(ppid, [pid]);
    else siblings.push(pid);
  }
  return table;
}

// The process and its descendants; null when the process is missing from the table.
function treeMemory(pid: number, table: ProcessTable): number | null {
  if (!table.rss.has(pid)) return null;
  let kibibytes = 0;
  const pending = [pid];
  const seen = new Set<number>();
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (seen.has(current)) continue;
    seen.add(current);
    kibibytes += table.rss.get(current) ?? 0;
    pending.push(...(table.children.get(current) ?? []));
  }
  return kibibytes * 1024;
}

function renderTrees(trees: TreeRoot[]): string {
  if (trees.length === 0) return "Nothing runs on this machine.\n";
  const lines = trees.flatMap((tree) => [
    `${tree.owner ?? "terminal"}: ${renderOwned(tree)}`,
    ...tree.assistants.flatMap((node) => renderNode(node, 1)),
  ]);
  if (trees.some((tree) => hasMemory(tree.assistants))) {
    lines.push(
      "",
      "Memory is approximate: the resident memory of each assistant's process tree, its agents " +
        "and the assistants it started included. Detached processes are missed.",
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderNode(node: AssistantNode, depth: number): string[] {
  const memory = node.memoryBytes === null ? "" : `, memory ~${formatBytes(node.memoryBytes)}`;
  const line =
    `${"  ".repeat(depth)}${node.assistantId}: ticket ${node.ticket ?? "-"}, ${node.cwd}, ` +
    `running ${formatDuration(node.runningSeconds)}, ${renderOwned(node)}${memory}`;
  return [line, ...node.assistants.flatMap((child) => renderNode(child, depth + 1))];
}

function renderOwned({ agents, watches, waiting }: Owned): string {
  return `agents ${agents.length}, watches ${watches}${waiting ? " (waiting)" : ""}`;
}

function hasMemory(nodes: AssistantNode[]): boolean {
  return nodes.some((node) => node.memoryBytes !== null || hasMemory(node.assistants));
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

function formatBytes(bytes: number): string {
  const mebibytes = bytes / 1024 ** 2;
  if (mebibytes < 1024) return `${Math.round(mebibytes)} MiB`;
  return `${(mebibytes / 1024).toFixed(1)} GiB`;
}
