import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { type ActiveBlocks, renderTemplate } from "../assistant/guide/render-template.js";
import { platformOf, resolveAssistantHarness } from "../assistant/harness.js";
import { dispatcherSessionId, resolveCallerIdentity } from "../caller-identity.js";
import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { formatDuration, parseDuration } from "../duration.js";
import { errorMessage } from "../errors.js";
import { listOf } from "../format.js";
import { CODING_AGENT_IDS, codingAgent, isCodingAgentId } from "../harness/registry.js";
import { parseCommandArgs } from "../parse-args.js";
import type { ProfileChoice } from "../settings.js";
import { readTemplate } from "../templates.js";
import { type Comparison, compareReading } from "./events.js";
import { resolveJudgeProfile } from "./judge.js";
import { RESERVED_FILTER_FLAGS, readSource } from "./sources/read-source.js";
import { runWatchNext } from "./watch-next.js";
import {
  createWatch,
  isOwnerKey,
  isWatchName,
  listOwners,
  listWatches,
  MAX_ENCODED_OWNER_LENGTH,
  removeWatch,
  type WatchRecord,
  type WatchSource,
  type WatchTarget,
  watchExists,
} from "./watch-store.js";

const GUIDE_TEMPLATE = "watch/guide.md";
const MIN_INTERVAL_MS = 10_000;
const DEFAULT_INTERVAL_MS = 60_000;
// A reading of the assistant store costs no call to a platform.
const DEFAULT_STORE_INTERVAL_MS = MIN_INTERVAL_MS;
// A judged change costs an agent run.
const DEFAULT_JUDGED_INTERVAL_MS = 300_000;
// The executable of each platform; `--cli` replaces it, such as by a launcher that selects the
// account or the workspace.
const DEFAULT_CLIS = { github: "gh", gitlab: "glab", linear: "linearis" } as const;
const PLATFORM_TARGETS = {
  github: ["issue", "pr", "issues"],
  gitlab: ["issue", "mr", "issues"],
  linear: ["issue", "issues"],
} as const;
const NUMBER_PATTERN = /^[1-9]\d*$/;
const LINEAR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

type WatchPlatform = keyof typeof PLATFORM_TARGETS;

export async function runWatch(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case "add":
        return await addWatch(ctx, rest);
      case "list":
        return listCommand(ctx, rest);
      case "remove":
        return removeCommand(ctx, rest);
      case "next":
        return await nextCommand(ctx, rest);
      case "--guide":
        assertNoArgument(rest, ctx);
        ctx.stdout.write(`${renderWatchGuide(ctx)}\n`);
        return 0;
      case "--help":
      case "-h":
        ctx.stdout.write(watchUsage(ctx));
        return 0;
      default:
        throw new CliError(`Unknown or missing watch command.\n\n${watchUsage(ctx)}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function watchUsage({ form, alignfirstHome }: CommandContext): string {
  return `Usage:
  ${form} watch add github (issue <number> | pr <number> | issues [-- <gh issue list filters>])
                    [--repo <owner/name>] [--cli <executable>]
  ${form} watch add gitlab (issue <iid> | mr <iid> | issues [-- <glab issue list filters>])
                    [--repo <group/project>] [--cli <executable>]
  ${form} watch add linear (issue <id> | issues [-- <linearis issues list filters>]) [--cli <executable>]
  ${form} watch add command --run "<shell command>" [--judge "<condition>"
                     [--judge-profile <name> [--judge-model <model>]]]
  ${form} watch add message <id> [--answer]
  ${form} watch add discussion <id> [--reads]
  ${form} watch list [--all] [--json]
  ${form} watch remove (<name>... | --all)
  ${form} watch next [--timeout <duration>] [--json]
  ${form} watch --guide

add options: --name <name> (default: derived from the source, such as github-pr-17) and
--interval <duration> (such as 30s, 5m, 1h; minimum 10s, default 1m, 5m with --judge, or 10s for a
message or a discussion).

--cli replaces the platform's CLI (gh, glab or linearis) with an executable that every poll runs,
such as a launcher that selects the account or the workspace. It takes no arguments.

--judge reports a changed command output only when a one-shot coding agent finds that the change
meets the condition. Each change costs one run. The judge's profile is --judge-profile, recorded
with the watch, else watch.judge in ${alignfirstHomeLabel(alignfirstHome)}/settings.json, else the project's profile for a
new session. Its model is --judge-model or watch.judge.model, else the profile's smallest.
${judgesKeeping("none")} judge without tools; ${judgesKeeping("some")} keep some tools and hooks
and can start configured MCP servers.

A message watch reports one event, then removes itself:
  - read, answered, cancelled or expired;
  - unread, for a message to a dispatcher whose supervisor does not run, or sent 24 hours ago;
  - with --answer, unanswered in place of read, once 30 minutes have passed since the read.
A discussion watch belongs to a side of the discussion, and lasts until the discussion is closed:
  - message, for each unread message of the other side;
  - read, with --reads, for each message of the owner that the other side has read;
  - closed, then the watch removes itself.
When nothing is left to watch, watch add prints the state and adds no watch. A dispatcher session is
refused the discussion watch: its supervisor opens a turn at each message.

Every command takes --owner <key>. A watch belongs to its owner, by default the caller identity:
ALIGNFIRST_ASSISTANT_ID for a non-interactive assistant, ALIGNFIRST_AGENT_ID for a coding agent
launched by \`${form} code\`, else the session ID of the detected coding agent. Without an
identity, --owner is required.

watch next polls the owner's watches until a poll yields events, prints them and exits. It is
refused in a dispatcher session: \`${form} dispatcher run\` polls, and the events open a later turn.
Read \`${form} watch --guide\` before using watches.
`;
}

function judgesKeeping(tools: "none" | "some"): string {
  const judges = CODING_AGENT_IDS.map((id) => codingAgent(id));
  const names = judges.flatMap(({ name, launch }) =>
    launch.restrictedTools === tools ? [name] : [],
  );
  return listOf(names, "and");
}

function assertNoArgument(args: string[], ctx: CommandContext): void {
  if (args.length > 0) throw new CliError(`Unexpected argument: ${args[0]}\n\n${watchUsage(ctx)}`);
}

function renderWatchGuide(ctx: CommandContext): string {
  const { harness } = resolveAssistantHarness(ctx.env);
  const active: ActiveBlocks = {
    platform: platformOf(harness),
    harness: isCodingAgentId(harness) ? harness : undefined,
  };
  return renderTemplate(readTemplate(GUIDE_TEMPLATE), GUIDE_TEMPLATE, active, ctx);
}

async function addWatch(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = watchUsage(ctx);
  const { own, filters } = splitFilters(args);
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args: own,
      options: {
        name: { type: "string" },
        interval: { type: "string" },
        owner: { type: "string" },
        repo: { type: "string" },
        cli: { type: "string" },
        run: { type: "string" },
        judge: { type: "string" },
        "judge-profile": { type: "string" },
        "judge-model": { type: "string" },
        answer: { type: "boolean" },
        reads: { type: "boolean" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  const source = buildSource(positionals, values, filters);
  if (source.kind === "discussion") assertNoDispatcherSession(ctx);
  const judge = nonBlank(values.judge, "--judge") ?? null;
  const judgeChoice = parseJudgeChoice(values, judge !== null);
  const owner = resolveOwner(ctx, values.owner);
  const intervalMs = parseInterval(values.interval) ?? defaultInterval(source, judge !== null);
  if (judge !== null) assertJudgeResolves(ctx, judgeChoice);
  selectName(ctx, owner, source, values.name);
  const { events, snapshot, ended } = await pollBaseline(ctx, source, owner);
  if (ended) {
    const state = events.map(({ type, summary }) => `${type}: ${summary}\n`).join("");
    ctx.stdout.write(`${state}Nothing is left to watch: no watch was added.\n`);
    return 0;
  }
  const now = new Date().toISOString();
  const record: Omit<WatchRecord, "name"> = {
    id: randomUUID(),
    owner,
    source,
    dir: ctx.cwd,
    intervalMs,
    judge,
    ...(judgeChoice === undefined ? {} : { judgeChoice }),
    snapshot,
    pending: [],
    failures: 0,
    createdAt: now,
    polledAt: now,
  };
  // Another call may take the name during the poll, or between the selection and the creation.
  let name = selectName(ctx, owner, source, values.name);
  while (!createWatch(ctx.alignfirstHome, { ...record, name }))
    name = selectName(ctx, owner, source, values.name);
  ctx.stdout.write(`Watch ${name} added for ${owner}.\n`);
  return 0;
}

function assertNoDispatcherSession(ctx: CommandContext): void {
  if (dispatcherSessionId(ctx.env) === undefined) return;
  throw new CliError(
    "Error: `watch add discussion` is refused in a dispatcher session: its supervisor opens a turn " +
      "at each message.",
  );
}

interface JudgeOptions {
  "judge-profile"?: string;
  "judge-model"?: string;
}

function parseJudgeChoice(options: JudgeOptions, judged: boolean): ProfileChoice | undefined {
  const profile = nonBlank(options["judge-profile"], "--judge-profile");
  const model = nonBlank(options["judge-model"], "--judge-model");
  if (model !== undefined && profile === undefined) {
    throw new CliError("Error: --judge-model requires --judge-profile.");
  }
  if (profile === undefined) return;
  if (!judged) throw new CliError("Error: --judge-profile requires --judge.");
  return model === undefined ? { profile } : { profile, model };
}

interface SplitArgs {
  own: string[];
  // After the first `--`: the filters of a list.
  filters?: string[];
}

function splitFilters(args: string[]): SplitArgs {
  const end = args.indexOf("--");
  if (end === -1) return { own: args };
  return { own: args.slice(0, end), filters: args.slice(end + 1) };
}

// The options that apply to some sources only.
interface SourceOptions {
  repo?: string;
  cli?: string;
  run?: string;
  judge?: string;
  answer?: boolean;
  reads?: boolean;
}

function buildSource(
  positionals: string[],
  options: SourceOptions,
  filters: string[] | undefined,
): WatchSource {
  const [kind, ...rest] = positionals;
  if (kind === "command") {
    assertOptionsOf("command", options, ["run", "judge"]);
    if (rest.length > 0) throw new CliError(`Error: unexpected argument "${rest[0]}".`);
    if (filters !== undefined) throw new CliError("Error: a command watch takes no filters.");
    if (options.run === undefined || options.run.trim() === "") {
      throw new CliError('Error: a command watch requires --run "<shell command>".');
    }
    return { kind, run: options.run };
  }
  if (kind === "message" || kind === "discussion") {
    return buildStoreSource(kind, rest, options, filters);
  }
  if (!isPlatform(kind)) {
    throw new CliError(
      "Error: the source is github, gitlab, linear, command, message or discussion.",
    );
  }
  const target = buildTarget(kind, rest, filters);
  const cli = nonBlank(options.cli, "--cli") ?? DEFAULT_CLIS[kind];
  if (kind === "linear") {
    assertOptionsOf(kind, options, ["cli"]);
    return { kind, target, cli };
  }
  assertOptionsOf(kind, options, ["repo", "cli"]);
  const repo = nonBlank(options.repo, "--repo");
  return repo === undefined ? { kind, target, cli } : { kind, target, repo, cli };
}

function buildStoreSource(
  kind: "message" | "discussion",
  args: string[],
  options: SourceOptions,
  filters: string[] | undefined,
): WatchSource {
  assertOptionsOf(kind, options, [kind === "message" ? "answer" : "reads"]);
  if (filters !== undefined) throw new CliError(`Error: a ${kind} watch takes no filters.`);
  const [value, ...extra] = args;
  if (extra.length > 0) throw new CliError(`Error: unexpected argument "${extra[0]}".`);
  const id = Number(value);
  if (value === undefined || !NUMBER_PATTERN.test(value) || !Number.isSafeInteger(id)) {
    throw new CliError(`Error: a ${kind} watch requires the number of a ${kind}.`);
  }
  if (kind === "message") return { kind, id, answer: options.answer ?? false };
  return { kind, id, reads: options.reads ?? false };
}

function assertOptionsOf(
  kind: string,
  options: SourceOptions,
  accepted: (keyof SourceOptions)[],
): void {
  for (const option of ["repo", "cli", "run", "judge", "answer", "reads"] as const) {
    if (options[option] !== undefined && !accepted.includes(option)) {
      throw new CliError(`Error: --${option} does not apply to a ${kind} watch.`);
    }
  }
}

function isPlatform(kind: string | undefined): kind is WatchPlatform {
  return kind !== undefined && Object.hasOwn(PLATFORM_TARGETS, kind);
}

function nonBlank(value: string | undefined, option: string): string | undefined {
  if (value !== undefined && value.trim() === "") throw new CliError(`Error: ${option} is blank.`);
  return value;
}

function buildTarget(
  platform: WatchPlatform,
  args: string[],
  filters: string[] | undefined,
): WatchTarget {
  const [type, id, ...extra] = args;
  const targets: readonly string[] = PLATFORM_TARGETS[platform];
  if (type === undefined || !targets.includes(type)) {
    throw new CliError(`Error: a ${platform} watch targets ${targets.join(", ")}.`);
  }
  if (type === "issues") {
    if (id !== undefined) throw new CliError(`Error: unexpected argument "${id}".`);
    assertNoReservedFilter(platform, filters ?? []);
    return { type, filters: filters ?? [] };
  }
  if (extra.length > 0) throw new CliError(`Error: unexpected argument "${extra[0]}".`);
  if (filters !== undefined) throw new CliError("Error: only an issues watch takes filters.");
  const pattern = platform === "linear" ? LINEAR_ID_PATTERN : NUMBER_PATTERN;
  if (id === undefined || !pattern.test(id)) {
    throw new CliError(`Error: ${platform} ${type} requires a valid identifier.`);
  }
  if (type === "issue" || type === "pr" || type === "mr") return { type, id };
  throw new CliError(`Error: a ${platform} watch targets ${targets.join(", ")}.`);
}

// The CLI adds the output, limit, page and repository flags itself.
function assertNoReservedFilter(platform: WatchPlatform, filters: string[]): void {
  for (const filter of filters) {
    const flag = RESERVED_FILTER_FLAGS[platform].find((reserved) => sets(filter, reserved));
    if (flag !== undefined) {
      throw new CliError(`Error: the filter ${flag} is reserved: the watch sets it.`);
    }
  }
}

// `--flag`, `--flag=value`, `-f` or `-fvalue`.
function sets(argument: string, flag: string): boolean {
  if (argument === flag || argument.startsWith(`${flag}=`)) return true;
  return !flag.startsWith("--") && argument.startsWith(flag) && !argument.startsWith("--");
}

/** A free name. The unnamed command watches share one default name: they are numbered. */
function selectName(
  ctx: CommandContext,
  owner: string,
  source: WatchSource,
  requested: string | undefined,
): string {
  const name = requested ?? defaultName(source);
  if (!isWatchName(name)) {
    throw new CliError(
      `Error: invalid watch name "${name}": use letters, digits, ".", "_" and "-". Pass --name.`,
    );
  }
  if (!watchExists(ctx.alignfirstHome, owner, name)) return name;
  if (requested !== undefined || source.kind !== "command") {
    throw new CliError(`Error: the watch ${name} exists. Pass another --name.`);
  }
  let number = 2;
  while (watchExists(ctx.alignfirstHome, owner, `${name}-${number}`)) ++number;
  return `${name}-${number}`;
}

function defaultName(source: WatchSource): string {
  if (source.kind === "command") return "command";
  if (source.kind === "message" || source.kind === "discussion") {
    return `${source.kind}-${source.id}`;
  }
  const { target } = source;
  if (target.type === "issues") return `${source.kind}-issues`;
  return `${source.kind}-${target.type}-${target.id}`;
}

function parseInterval(value: string | undefined): number | undefined {
  if (value === undefined) return;
  const intervalMs = parseDuration(value, "--interval");
  if (intervalMs < MIN_INTERVAL_MS) throw new CliError("Error: --interval is at least 10s.");
  return intervalMs;
}

function defaultInterval({ kind }: WatchSource, judged: boolean): number {
  if (kind === "message" || kind === "discussion") return DEFAULT_STORE_INTERVAL_MS;
  return judged ? DEFAULT_JUDGED_INTERVAL_MS : DEFAULT_INTERVAL_MS;
}

// Every watch command resolves its owner here, so that all of them accept the same keys.
function resolveOwner(ctx: CommandContext, owner: string | undefined): string {
  const key = ownerKey(ctx, owner);
  if (isOwnerKey(key)) return key;
  throw new CliError(
    `Error: the owner key is too long: at most ${MAX_ENCODED_OWNER_LENGTH} characters once percent-encoded.`,
  );
}

function ownerKey(ctx: CommandContext, owner: string | undefined): string {
  if (owner !== undefined) {
    if (owner.trim() === "") throw new CliError("Error: --owner is blank.");
    return owner;
  }
  const identity = resolveCallerIdentity(ctx.env);
  if (identity !== undefined) return identity.key;
  throw new CliError(
    "Error: no caller identity in this environment. Pass --owner <key>: the same key on every watch command.",
  );
}

// A judge whose profile or model does not resolve would fail at every change.
function assertJudgeResolves(ctx: CommandContext, choice: ProfileChoice | undefined): void {
  try {
    resolveJudgeProfile(ctx, ctx.cwd, choice);
  } catch (error) {
    throw new CliError(
      "Error: the judge cannot run, so no watch was added: " +
        errorMessage(error).replace(/^Error: /, ""),
    );
  }
}

async function pollBaseline(
  ctx: CommandContext,
  source: WatchSource,
  owner: string,
): Promise<Comparison> {
  const { env, alignfirstHome, form, cwd } = ctx;
  try {
    return compareReading(
      undefined,
      await readSource(source, cwd, { env, alignfirstHome, form, owner }),
    );
  } catch (error) {
    throw new CliError(
      `Error: the first poll failed, so no watch was added: ${errorMessage(error)}`,
    );
  }
}

function listCommand(ctx: CommandContext, args: string[]): number {
  const usage = watchUsage(ctx);
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        all: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        owner: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  if (values.all && values.owner !== undefined) {
    throw new CliError("Error: --all lists every owner: it takes no --owner.");
  }
  const owners = values.all ? listOwners(ctx.alignfirstHome) : [resolveOwner(ctx, values.owner)];
  const records = owners.flatMap((owner) => listWatches(ctx.alignfirstHome, owner));
  if (values.json) {
    const printed = records.map(({ snapshot: _snapshot, ...record }) => record);
    ctx.stdout.write(`${JSON.stringify(printed, undefined, 2)}\n`);
    return 0;
  }
  ctx.stdout.write(values.all ? renderOwners(ctx, owners) : renderWatches(records, ""));
  return 0;
}

function renderOwners(ctx: CommandContext, owners: string[]): string {
  if (owners.length === 0) return "No watch.\n";
  return owners
    .map((owner) => `${owner}:\n${renderWatches(listWatches(ctx.alignfirstHome, owner), "  ")}`)
    .join("");
}

function renderWatches(records: WatchRecord[], indent: string): string {
  if (records.length === 0) return `${indent}No watch.\n`;
  return records.map((record) => `${indent}${describeWatch(record)}\n`).join("");
}

function describeWatch(record: WatchRecord): string {
  const judge = record.judge === null ? "" : ` --judge ${JSON.stringify(record.judge)}`;
  const choice = record.judgeChoice;
  const profile = choice === undefined ? "" : ` --judge-profile ${choice.profile}`;
  const model = choice?.model === undefined ? "" : ` --judge-model ${choice.model}`;
  const parts = [
    record.name,
    `${describeSource(record.source)}${judge}${profile}${model}`,
    `every ${formatDuration(record.intervalMs)}`,
    `polled ${record.polledAt}`,
  ];
  if (record.ended) parts.push("ended");
  if (record.failures > 0) parts.push(`${record.failures} failed polls`);
  return parts.join("  ");
}

function describeSource(source: WatchSource): string {
  if (source.kind === "command") return `command --run ${JSON.stringify(source.run)}`;
  if (source.kind === "message") return `message ${source.id}${source.answer ? " --answer" : ""}`;
  if (source.kind === "discussion") {
    return `discussion ${source.id}${source.reads ? " --reads" : ""}`;
  }
  const { target } = source;
  const words: string[] = [source.kind];
  words.push(...(target.type === "issues" ? ["issues"] : [target.type, target.id]));
  if (source.kind !== "linear" && source.repo !== undefined) words.push("--repo", source.repo);
  if (source.cli !== DEFAULT_CLIS[source.kind]) words.push("--cli", source.cli);
  // Everything after `--` is a filter.
  if (target.type === "issues" && target.filters.length > 0) words.push("--", ...target.filters);
  return words.join(" ");
}

function removeCommand(ctx: CommandContext, args: string[]): number {
  const usage = watchUsage(ctx);
  const { values, positionals } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        all: { type: "boolean", default: false },
        owner: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  if (values.all === positionals.length > 0) {
    throw new CliError("Error: name the watches to remove, or pass --all.");
  }
  const owner = resolveOwner(ctx, values.owner);
  const names = values.all
    ? listWatches(ctx.alignfirstHome, owner).map((record) => record.name)
    : positionals;
  const missing = names.filter(
    (name) => !isWatchName(name) || !watchExists(ctx.alignfirstHome, owner, name),
  );
  if (missing.length > 0) {
    throw new CliError(`Error: no watch ${missing.join(", ")} for ${owner}. Nothing was removed.`);
  }
  for (const name of names) removeWatch(ctx.alignfirstHome, owner, name);
  ctx.stdout.write(names.length === 0 ? "No watch.\n" : `Removed: ${names.join(", ")}.\n`);
  return 0;
}

async function nextCommand(ctx: CommandContext, args: string[]): Promise<number> {
  const usage = watchUsage(ctx);
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        timeout: { type: "string" },
        json: { type: "boolean", default: false },
        owner: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }),
  );
  if (values.help) {
    ctx.stdout.write(usage);
    return 0;
  }
  if (dispatcherSessionId(ctx.env) !== undefined) {
    throw new CliError(
      `Error: \`watch next\` is refused in a dispatcher session: \`${ctx.form} dispatcher run\` polls ` +
        "its watches. End your turn: their events open a later one.",
    );
  }
  return runWatchNext(ctx, {
    owner: resolveOwner(ctx, values.owner),
    timeoutMs:
      values.timeout === undefined ? undefined : parseDuration(values.timeout, "--timeout"),
    json: values.json,
  });
}
