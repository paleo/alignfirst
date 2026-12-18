import {
  createQaBusThread,
  getQaBusState,
  injectQaBusInboundMessage,
  pollQaBus,
  type QaBusConversation,
  type QaBusMessage,
  type QaBusPollResult,
} from "@alignfirst/openclaw-channel-mock-core";
import { AssertionError } from "./assertion-error.js";
import { judgeCostUsd } from "./cost.js";
import type { JudgePrices } from "./judge-settings.js";
import { execInGateway, type ExecInGatewayOptions, type ExecInGatewayResult } from "./exec-rpc.js";
import {
  judgeLLM,
  judgeLLMJson,
  judgeLLMRaw,
  type JudgeUsage,
  type JudgeVerdict,
  type JudgeVerdictJson,
  type JudgeVerdictRaw,
} from "./judge.js";
import type {
  ActionEntry,
  AgentToolCall,
  AssertionRecord,
  AugmentPatch,
  ChannelId,
  CliMockCall,
  CliMockEntry,
  CliMockHandler,
  EmitSink,
  ErrorScenarioResult,
  InboundSentEntry,
  OutboundReceivedEntry,
  ReportEntry,
  ScenarioFailure,
  ScenarioLogNote,
  ScenarioResult,
} from "./report.js";
import { parseAgentToolCalls, type TranscriptScope } from "./transcript-log.js";
import {
  createUnavailableWebchatDriver,
  createWebchatDriver,
  WEBCHAT_SURFACE,
  type WebchatDriver,
} from "./webchat.js";

const BUS_URL = process.env.OPENCLAW_TEST_BUS_URL ?? "http://bus:43123";

export type { ChannelId } from "./report.js";
export type Conversation = QaBusConversation;
export type BusMessage = QaBusMessage;

export interface PollResult {
  messages: BusMessage[];
  nextCursor: number;
}

export interface SendInboundResult {
  message: BusMessage;
  entry: InboundSentEntry;
}

export interface WaitForOutboundResult {
  match: BusMessage;
  entry: OutboundReceivedEntry;
  nextCursor: number;
}

export type MockCliRegisterMode = "register" | "replace" | "ifAbsent";

export interface MockCliRegisterOptions {
  /**
   * - `"register"` (default): throws if a handler is already registered for `name`.
   * - `"replace"`: overwrites the existing handler; throws if none was registered.
   * - `"ifAbsent"`: no-op if a handler is already registered.
   */
  mode?: MockCliRegisterMode;
}

export interface ScenarioContext {
  channel: ChannelId;
  conversationId: string;
  accountId: ChannelId;
  /** The bus the gateway's channel plugins talk to; for direct bus calls such as fault injection. */
  busUrl: string;
  /**
   * The most recent agent-action entry (`outboundReceived` / `cliMock`).
   * Capture this synchronously after `await` resolves to
   * pin a handle to the action before any further awaits could overwrite it.
   * `inboundSent` is scenario-emitted and does not update this property.
   */
  readonly currentEntry: ActionEntry | undefined;
  /**
   * `true` once the scenario has called `markScenarioAsEnded`. After that, the
   * mock-cli server stops dispatching to registered handlers — any incoming
   * call (typically a lingering agent action firing after the verdict is in)
   * is answered with a "scenario ended" stub message and recorded as a
   * post-end cliMock entry that does **not** affect the result.
   */
  readonly isScenarioEnded: boolean;
  /**
   * Declare the scenario's verdict signals are all in. From this point on
   * the runner stops attributing tool-call failures to this scenario.
   * Optional `reason` is recorded in the scenarioLog (e.g. `"PASS"`).
   */
  markScenarioAsEnded(reason?: string): void;
  log(message: string): void;
  log(opts: { attachTo: ActionEntry; label?: string; extra?: unknown }): void;
  /** The app driver; its calls throw when the cell's surface is not `webchat`. */
  readonly webchat: WebchatDriver;
  // On the `webchat` surface, the bus-backed members (`sendInbound`, `createThread`, `poll`,
  // `waitForOutbound`, `expectNoOutbound`) throw.
  sendInbound(input: SendInboundInput): Promise<SendInboundResult>;
  /**
   * Seed a thread the bot did not open, as a human creating one on the surface. Returns its id,
   * to be passed as `sendInbound`'s `threadId`.
   */
  createThread(input: CreateThreadInput): Promise<string>;
  poll(opts: { sinceCursor: number; timeoutMs?: number }): Promise<PollResult>;
  waitForOutbound(
    predicate: (m: BusMessage) => boolean,
    opts: WaitForOutboundOptions,
  ): Promise<WaitForOutboundResult>;
  expectNoOutbound(
    predicate: (m: BusMessage) => boolean,
    opts: { withinMs: number; sinceCursor: number },
  ): Promise<{ nextCursor: number }>;
  assertRegex(actual: string, pattern: RegExp, label: string): void;
  assertEqual<T>(actual: T, expected: T, label: string): void;
  assertLength(
    value: { length: number } | string | unknown[],
    expected: number,
    label: string,
  ): void;
  /**
   * LLM judgement, through Anthropic or OpenRouter. The verdict is recorded as an `AssertionRecord`
   * on the `attachTo` action entry — usually the entry returned by
   * `waitForOutbound` / `sendInbound`, or a snapshot of `ctx.currentEntry`
   * taken right after the relevant `await` resolves.
   */
  judgeLLM(p: {
    attachTo: ActionEntry;
    message: string;
    rubric: string;
    label: string;
    maxTokens?: number;
  }): Promise<JudgeVerdict>;
  judgeLLMJson<T>(p: {
    message: string;
    prompt: string;
    returnType: string;
    label: string;
    maxTokens?: number;
  }): Promise<JudgeVerdictJson<T>>;
  judgeLLMRaw(p: { prompt: string; label: string; maxTokens?: number }): Promise<JudgeVerdictRaw>;
  getCursor(): Promise<number>;
  mockCli(name: string, handler: CliMockHandler, opts?: MockCliRegisterOptions): void;
  /**
   * Execute an arbitrary command inside the gateway container via the exec
   * watcher RPC. Always resolves once the wrapped command finishes (with its
   * exit code, stdout, and stderr — non-zero exits do NOT throw). Throws only
   * on transport failure or hard timeout (`timeoutMs + 5s` headroom for the
   * watcher to record a kill before this side gives up).
   */
  execInGateway(argv: string[], opts?: ExecInGatewayOptions): Promise<ExecInGatewayResult>;
  /**
   * Poll the session transcripts until an agent tool call matches `predicate`,
   * then record a passing `AssertionRecord` on the current entry and return the
   * call. On timeout, record a failing assertion and throw (hard-fail) — use it
   * to assert the agent took a specific action (read a file, ran a command).
   * Aggregates across all the conversation's sessions, so it sees thread and
   * subagent tool calls; the transcript is appended per message, so calls from
   * a turn still in flight are already visible.
   */
  waitForAgentToolCall(
    predicate: (call: AgentToolCall) => boolean,
    opts: WaitForAgentToolCallOptions,
  ): Promise<AgentToolCall>;
  /**
   * One-shot parse of the conversation's agent tool calls from the session
   * transcripts — no waiting, no assertion recorded.
   */
  getAgentToolCalls(): Promise<AgentToolCall[]>;
}

export interface WaitForAgentToolCallOptions {
  /** Assertion label recorded on the current entry. */
  label: string;
  /** Default 30_000. */
  timeoutMs?: number;
  /** Default 500. */
  pollMs?: number;
}

export interface WaitForOutboundOptions {
  sinceCursor: number;
  timeoutMs?: number;
  failFastUnmatchedOutbounds?: number | false;
  /**
   * Liveness fail-fast: throw when a mocked CLI invoked *during this wait* is
   * followed by neither a CLI call nor any outbound for this long (default
   * 60s). CLI calls from before the wait never arm it; any outbound disarms it
   * until the next CLI call. `false` disables it — for waits where long
   * non-CLI agent work (exec calls, delegation) legitimately follows a CLI
   * call with no post in between.
   */
  failFastCliMockGraceMs?: number | false;
}

export interface ScenarioInternals {
  finalize(opts?: { failure?: ScenarioFailure }): {
    entries: ReportEntry[];
    judgeUsages: JudgeUsage[];
    result: ScenarioResult;
  };
  emitOutboundReceived(m: BusMessage): void;
  emitCliMock(call: CliMockCall): void;
  getMockHandlers(): Map<string, CliMockHandler>;
  peekEntries(): { entries: ReportEntry[] };
  isScenarioEnded(): boolean;
  /** The session keys `ctx.webchat` touched, for transcript capture. */
  sessionKeys(): readonly string[];
}

export interface SendInboundInput {
  senderId: string;
  senderName?: string;
  text: string;
  threadId?: string;
  /** Thread name carried by the message, as a surface reports it. */
  threadTitle?: string;
  conversation?: Conversation;
}

export interface CreateThreadInput {
  title: string;
  /** The surface user who opened it. Defaults to the bot, so a human thread must name one. */
  createdBy?: string;
}

export function createContext(params: {
  channel: ChannelId;
  conversationId: string;
  /** Scenario start time; bounds the transcript window for `waitForAgentToolCall`. */
  startedAtIso?: string;
  emitSink?: EmitSink;
  /** Prices each judge call; without them, its cost is unknown. */
  judgePrices?: JudgePrices;
}): { ctx: ScenarioContext; internals: ScenarioInternals } {
  const { channel, conversationId, emitSink, judgePrices } = params;
  const startedAtIso = params.startedAtIso ?? new Date().toISOString();
  const accountId: ChannelId = channel;
  const entries: ReportEntry[] = [];
  const judgeUsages: JudgeUsage[] = [];
  const mockHandlers = new Map<string, CliMockHandler>();
  const outboundWaiters = new Map<string, (entry: OutboundReceivedEntry) => void>();
  const outboundByMessageId = new Map<string, OutboundReceivedEntry>();
  let nextEntrySeq = 0;
  let currentEntry: ActionEntry | undefined;
  let lastCliMock: { atMs: number; entry: CliMockEntry } | undefined;
  let scenarioEnded = false;

  const nextEntrySeqTs = (): { entrySeq: number; ts: string } => ({
    entrySeq: nextEntrySeq++,
    ts: new Date().toISOString(),
  });

  const emit = <T extends ReportEntry>(entry: T): T => {
    entries.push(entry);
    emitSink?.({ type: "entry", entry });
    return entry;
  };

  const emitAugment = (entrySeq: number, patch: AugmentPatch): void => {
    emitSink?.({ type: "augment", entrySeq, patch });
  };

  const setCurrentEntry = <T extends ActionEntry>(entry: T): T => {
    currentEntry = entry;
    if (entry.kind === "cliMock") {
      lastCliMock = { atMs: Date.now(), entry: entry as CliMockEntry };
    }
    return entry;
  };

  const emitOutboundReceived = (m: BusMessage): void => {
    const entry: OutboundReceivedEntry = {
      ...nextEntrySeqTs(),
      kind: "outboundReceived",
      messageId: m.id,
      text: m.text,
      ...(m.threadId !== undefined ? { threadId: m.threadId } : {}),
    };
    emit(entry);
    setCurrentEntry(entry);
    outboundByMessageId.set(m.id, entry);
    const waiter = outboundWaiters.get(m.id);
    if (waiter) {
      outboundWaiters.delete(m.id);
      waiter(entry);
    }
  };

  const emitCliMock = (call: CliMockCall): void => {
    const entry: CliMockEntry = { ...nextEntrySeqTs(), kind: "cliMock", call };
    emit(entry);
    setCurrentEntry(entry);
    if (call.handlerError) {
      const failure: ScenarioFailure = {
        name: call.handlerError.name,
        message: call.handlerError.message,
        ...(call.handlerError.stack ? { stack: call.handlerError.stack } : {}),
        source: "cliMock",
      };
      entry.failure = failure;
      emitAugment(entry.entrySeq, { kind: "failure", failure });
    }
  };

  const sessionKeys = new Set<string>();
  const onWebchat = channel === WEBCHAT_SURFACE;
  const webchat = onWebchat
    ? createWebchatDriver({ execInGateway, emit, nextEntrySeqTs, setCurrentEntry, sessionKeys })
    : createUnavailableWebchatDriver();
  const busMembers: BusMembers = {
    sendInbound: (input) => sendInbound({ emit, nextEntrySeqTs }, accountId, conversationId, input),
    createThread: (input) => createThread(accountId, conversationId, input),
    poll: (opts) => poll(accountId, opts),
    waitForOutbound: (predicate, opts) =>
      waitForOutbound(
        {
          accountId,
          awaitEntry: (id) => awaitOutboundEntry(id),
          getLastCliMock: () => lastCliMock,
        },
        predicate,
        opts,
      ),
    expectNoOutbound: (predicate, opts) => expectNoOutbound(accountId, predicate, opts),
  };
  const transcriptScope = (): TranscriptScope => ({
    conversationId,
    startedAtIso,
    sessionKeys: [...sessionKeys],
  });

  const ctx: ScenarioContext = {
    channel,
    conversationId,
    accountId,
    busUrl: BUS_URL,
    get currentEntry() {
      return currentEntry;
    },
    get isScenarioEnded() {
      return scenarioEnded;
    },
    markScenarioAsEnded: (reason) => {
      if (scenarioEnded) return;
      scenarioEnded = true;
      const message =
        reason !== undefined && reason.length > 0 ? `scenario ended: ${reason}` : "scenario ended";
      emit({ ...nextEntrySeqTs(), kind: "scenarioLog", message });
    },
    log: ((arg: string | { attachTo: ActionEntry; label?: string; extra?: unknown }) => {
      if (typeof arg === "string") {
        emit({ ...nextEntrySeqTs(), kind: "scenarioLog", message: arg });
        return;
      }
      const note: ScenarioLogNote = {
        ts: new Date().toISOString(),
        label: arg.label,
        extra: arg.extra,
      };
      arg.attachTo.scenarioLog = note;
      emitAugment(arg.attachTo.entrySeq, { kind: "scenarioLog", scenarioLog: note });
    }) as ScenarioContext["log"],
    webchat,
    ...(onWebchat ? unavailableBusMembers() : busMembers),
    assertRegex: (actual, pattern, label) =>
      assertRegex({ getCurrentEntry: () => currentEntry, emitAugment }, actual, pattern, label),
    assertEqual: (actual, expected, label) =>
      assertEqual({ getCurrentEntry: () => currentEntry, emitAugment }, actual, expected, label),
    assertLength: (value, expected, label) =>
      assertLength({ getCurrentEntry: () => currentEntry, emitAugment }, value, expected, label),
    judgeLLM: (p) => callJudgeVerdict({ emitAugment, judgeUsages, judgePrices }, p),
    judgeLLMJson: (p) => callJudgeJson(judgeUsages, p),
    judgeLLMRaw: (p) => callJudgeRaw(judgeUsages, p),
    getCursor,
    mockCli: (name, handler, opts) => registerMockCli(mockHandlers, name, handler, opts),
    execInGateway: (argv, opts) => execInGateway(argv, opts),
    waitForAgentToolCall: (predicate, opts) =>
      waitForAgentToolCall(
        { transcriptScope, getCurrentEntry: () => currentEntry, emitAugment },
        predicate,
        opts,
      ),
    getAgentToolCalls: () => parseAgentToolCalls(transcriptScope()),
  };

  const internals: ScenarioInternals = {
    finalize: (opts) => {
      const result = computeResult(entries, currentEntry, emitAugment, opts?.failure);
      return { entries, judgeUsages, result };
    },
    emitOutboundReceived,
    emitCliMock,
    getMockHandlers: () => mockHandlers,
    peekEntries: () => ({ entries }),
    isScenarioEnded: () => scenarioEnded,
    sessionKeys: () => [...sessionKeys],
  };

  function awaitOutboundEntry(messageId: string): Promise<OutboundReceivedEntry> {
    const existing = outboundByMessageId.get(messageId);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      outboundWaiters.set(messageId, resolve);
    });
  }

  return { ctx, internals };
}

type BusMembers = Pick<
  ScenarioContext,
  "sendInbound" | "createThread" | "poll" | "waitForOutbound" | "expectNoOutbound"
>;

function unavailableBusMembers(): BusMembers {
  const unavailable = (member: string) => (): never => {
    throw new Error(`${member} is not available on the webchat surface`);
  };
  return {
    sendInbound: unavailable("sendInbound"),
    createThread: unavailable("createThread"),
    poll: unavailable("poll"),
    waitForOutbound: unavailable("waitForOutbound"),
    expectNoOutbound: unavailable("expectNoOutbound"),
  };
}

interface EmitDeps {
  emit: <T extends ReportEntry>(entry: T) => T;
  nextEntrySeqTs: () => { entrySeq: number; ts: string };
}

interface AttachDeps {
  getCurrentEntry: () => ActionEntry | undefined;
  emitAugment: (entrySeq: number, patch: AugmentPatch) => void;
}

function computeResult(
  entries: ReportEntry[],
  currentEntry: ActionEntry | undefined,
  emitAugment: (entrySeq: number, patch: AugmentPatch) => void,
  scenarioFailure: ScenarioFailure | undefined,
): ScenarioResult {
  if (scenarioFailure && currentEntry && !currentEntry.failure) {
    currentEntry.failure = scenarioFailure;
    emitAugment(currentEntry.entrySeq, { kind: "failure", failure: scenarioFailure });
  }

  const failedEntry = findFailedEntry(entries);
  if (failedEntry) {
    return {
      verdict: "fail",
      cause: "failedEntry",
      entrySeq: failedEntry.entrySeq,
      message: `[entry #${failedEntry.entrySeq}] ${failedEntry.failure?.message ?? ""}`,
    };
  }

  if (!scenarioFailure) return { verdict: "pass" };

  const result: ErrorScenarioResult = {
    verdict: "fail",
    cause: "error",
    source: scenarioFailure.source,
    errorName: scenarioFailure.name,
    message: scenarioFailure.message,
  };
  if (scenarioFailure.stack) result.stack = scenarioFailure.stack;
  return result;
}

function findFailedEntry(entries: ReportEntry[]): ActionEntry | undefined {
  for (const e of entries) {
    if (e.kind === "scenarioLog") continue;
    if (e.failure) return e;
  }
  return;
}

function pushAssertion(
  deps: Pick<AttachDeps, "emitAugment">,
  target: ActionEntry | undefined,
  record: AssertionRecord,
): void {
  if (!target) return;
  if (!target.assertions) target.assertions = [];
  target.assertions.push(record);
  deps.emitAugment(target.entrySeq, { kind: "assertion", assertion: record });
}

function registerMockCli(
  handlers: Map<string, CliMockHandler>,
  name: string,
  handler: CliMockHandler,
  opts: MockCliRegisterOptions | undefined,
): void {
  const mode: MockCliRegisterMode = opts?.mode ?? "register";
  const exists = handlers.has(name);
  if (mode === "register") {
    if (exists) throw new Error(`mockCli: handler for "${name}" already registered`);
    handlers.set(name, handler);
    return;
  }
  if (mode === "replace") {
    if (!exists) throw new Error(`mockCli: no handler for "${name}" to replace`);
    handlers.set(name, handler);
    return;
  }
  // "ifAbsent"
  if (!exists) handlers.set(name, handler);
}

async function sendInbound(
  deps: EmitDeps,
  accountId: ChannelId,
  conversationId: string,
  input: SendInboundInput,
): Promise<SendInboundResult> {
  const conversation: Conversation = input.conversation ?? {
    kind: "channel",
    id: conversationId,
    title: conversationId,
  };
  const r = await injectQaBusInboundMessage({
    baseUrl: BUS_URL,
    input: {
      accountId,
      conversation,
      senderId: input.senderId,
      senderName: input.senderName,
      text: input.text,
      threadId: input.threadId,
      threadTitle: input.threadTitle,
    },
  });
  const entry: InboundSentEntry = {
    ...deps.nextEntrySeqTs(),
    kind: "inboundSent",
    messageId: r.message.id,
    text: input.text,
    senderId: input.senderId,
    ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
    ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
  };
  deps.emit(entry);
  return { message: r.message, entry };
}

async function createThread(
  accountId: ChannelId,
  conversationId: string,
  input: CreateThreadInput,
): Promise<string> {
  const r = await createQaBusThread({
    baseUrl: BUS_URL,
    accountId,
    conversationId,
    title: input.title,
    createdBy: input.createdBy,
  });
  return r.thread.id;
}

async function poll(
  accountId: ChannelId,
  opts: { sinceCursor: number; timeoutMs?: number },
): Promise<PollResult> {
  const timeoutMs = opts.timeoutMs ?? 1000;
  // Client-side hard stop. The bus holds the long-poll for `timeoutMs` then answers, but a wedged
  // bus or a half-open connection would hang this `fetch` forever — and callers loop on their own
  // deadline (`waitForOutbound`), so a hung poll silently defeats that deadline and the runner never
  // exits (the intermittent post-verdict hang). Abort a bit past the server hold so a stall surfaces
  // as an empty poll and the caller's loop keeps ticking toward its real timeout.
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), timeoutMs + 2_000);
  let r: QaBusPollResult;
  try {
    r = await pollQaBus({
      baseUrl: BUS_URL,
      accountId,
      cursor: opts.sinceCursor,
      timeoutMs,
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) return { messages: [], nextCursor: opts.sinceCursor };
    throw err;
  } finally {
    clearTimeout(abortTimer);
  }
  const messages = r.events
    .filter((e) => e.kind === "outbound-message" || e.kind === "message-edited")
    .map((e) => (e as { message: BusMessage }).message);
  return { messages, nextCursor: r.cursor };
}

export interface WaitForOutboundDeps {
  accountId: ChannelId;
  awaitEntry: (id: string) => Promise<OutboundReceivedEntry>;
  getLastCliMock: () => { atMs: number; entry: CliMockEntry } | undefined;
}

export interface WaitForOutboundOpts {
  sinceCursor: number;
  timeoutMs?: number;
  failFastUnmatchedOutbounds?: number | false;
  failFastCliMockGraceMs?: number | false;
  pollImpl?: (
    accountId: ChannelId,
    opts: { sinceCursor: number; timeoutMs?: number },
  ) => Promise<PollResult>;
  nowImpl?: () => number;
}

export async function waitForOutbound(
  deps: WaitForOutboundDeps,
  predicate: (m: BusMessage) => boolean,
  opts: WaitForOutboundOpts,
): Promise<WaitForOutboundResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxUnmatched = opts.failFastUnmatchedOutbounds ?? 3;
  // 60s: OpenClaw 2026.8 turns run noticeably longer between a CLI call and the
  // turn-end post, and Slack sessions post nothing before turn end.
  const cliMockGraceMs = opts.failFastCliMockGraceMs ?? 60_000;
  const pollFn = opts.pollImpl ?? poll;
  const now = opts.nowImpl ?? Date.now;
  const deadline = now() + timeoutMs;
  // The grace fail-fast is a liveness heuristic: it fires only when the newest
  // activity this wait has observed is a mocked-CLI call that then went quiet.
  // A CLI call from before the wait started never arms it, and any outbound
  // observed after the call disarms it (the unmatched fail-fast polices those).
  const baselineCliSeq = deps.getLastCliMock()?.entry.entrySeq ?? -1;
  let lastOutboundAtMs: number | undefined;
  let cursor = opts.sinceCursor;
  let unmatched = 0;
  let lastUnmatched: BusMessage | undefined;

  while (now() < deadline) {
    const remaining = Math.max(0, deadline - now());
    const { messages, nextCursor } = await pollFn(deps.accountId, {
      sinceCursor: cursor,
      timeoutMs: Math.min(5000, remaining),
    });
    cursor = nextCursor;

    const match = messages.find(predicate);
    if (match) {
      const entry = await deps.awaitEntry(match.id);
      return { match, entry, nextCursor };
    }

    if (messages.length > 0) {
      lastOutboundAtMs = now();
      unmatched += messages.length;
      lastUnmatched = messages[messages.length - 1];
      if (maxUnmatched !== false && unmatched >= maxUnmatched) {
        throw await unmatchedFastFailError(deps, unmatched, lastUnmatched);
      }
    }

    if (cliMockGraceMs !== false) {
      const last = deps.getLastCliMock();
      const armed =
        last !== undefined &&
        last.entry.entrySeq > baselineCliSeq &&
        (lastOutboundAtMs === undefined || lastOutboundAtMs < last.atMs);
      if (armed && now() - last.atMs >= cliMockGraceMs) {
        throw cliMockGraceFastFailError(cliMockGraceMs, last.entry);
      }
    }
  }
  throw new AssertionError(`waitForOutbound timed out after ${timeoutMs}ms`);
}

function truncate(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ");
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

async function unmatchedFastFailError(
  deps: WaitForOutboundDeps,
  count: number,
  msg: BusMessage,
): Promise<AssertionError> {
  const entry = await raceTimeout(deps.awaitEntry(msg.id), 50);
  const seqOrId = entry ? `entrySeq=${entry.entrySeq}` : `msg=${msg.id}`;
  const thread = msg.threadId !== undefined ? `threadId=${msg.threadId}` : "no threadId";
  const text = truncate(msg.text);
  return new AssertionError(
    `waitForOutbound: agent posted ${count} outbounds but none matched the predicate\n` +
      `  observed: outbound ${seqOrId} (${thread}, text=${JSON.stringify(text)})`,
  );
}

function cliMockGraceFastFailError(graceMs: number, entry: CliMockEntry): AssertionError {
  const cli = entry.call.cli;
  const argvHead = truncate(entry.call.argv.join(" "));
  return new AssertionError(
    `waitForOutbound: agent invoked a mocked CLI during this wait and posted no outbound for ${graceMs}ms\n` +
      `  observed: cliMock ${cli} (argv head: ${JSON.stringify(argvHead)}), then silence`,
  );
}

function raceTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race<T | undefined>([
    p,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
  ]);
}

async function expectNoOutbound(
  accountId: ChannelId,
  predicate: (m: BusMessage) => boolean,
  opts: { withinMs: number; sinceCursor: number },
): Promise<{ nextCursor: number }> {
  const deadline = Date.now() + opts.withinMs;
  let cursor = opts.sinceCursor;
  while (Date.now() < deadline) {
    const remaining = Math.max(0, deadline - Date.now());
    const { messages, nextCursor } = await poll(accountId, {
      sinceCursor: cursor,
      timeoutMs: Math.min(remaining, 1000),
    });
    cursor = nextCursor;
    const offender = messages.find(predicate);
    if (offender) {
      throw new AssertionError(
        `expectNoOutbound: forbidden message arrived: ${JSON.stringify({
          id: offender.id,
          text: offender.text,
          threadId: offender.threadId,
        })}`,
      );
    }
  }
  return { nextCursor: cursor };
}

interface WaitForToolCallDeps extends AttachDeps {
  /** Read per poll, so session keys added mid-scenario count. */
  transcriptScope: () => TranscriptScope;
}

async function waitForAgentToolCall(
  deps: WaitForToolCallDeps,
  predicate: (call: AgentToolCall) => boolean,
  opts: WaitForAgentToolCallOptions,
): Promise<AgentToolCall> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  // Each poll spawns a full transcript dump inside the gateway container —
  // keep the cadence low enough not to load the system under test.
  const pollMs = opts.pollMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;
  let calls: AgentToolCall[] = [];
  while (Date.now() < deadline) {
    calls = await parseAgentToolCalls(deps.transcriptScope());
    const match = calls.find(predicate);
    if (match) {
      pushAssertion(deps, deps.getCurrentEntry(), { label: opts.label, ok: true });
      return match;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  const detail = `no agent tool call matched within ${timeoutMs}ms; observed: ${summarizeToolCalls(calls)}`;
  pushAssertion(deps, deps.getCurrentEntry(), { label: opts.label, ok: false, detail });
  throw new AssertionError(`${opts.label}: ${detail}`);
}

function summarizeToolCalls(calls: AgentToolCall[]): string {
  if (calls.length === 0) return "(none)";
  return calls.map((c) => `${c.toolName}${toolCallHint(c.input)}`).join("; ");
}

function toolCallHint(input: unknown): string {
  if (!isRecord(input)) return "";
  if (typeof input.path === "string") return ` ${input.path}`;
  if (typeof input.command === "string") return ` ${input.command.slice(0, 60)}`;
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertRegex(deps: AttachDeps, actual: string, pattern: RegExp, label: string): void {
  failingAssert(
    deps,
    pattern.test(actual),
    label,
    `value=${JSON.stringify(actual)} pattern=${pattern.source}`,
  );
}

function assertEqual<T>(deps: AttachDeps, actual: T, expected: T, label: string): void {
  failingAssert(
    deps,
    actual === expected,
    label,
    `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
  );
}

function assertLength(
  deps: AttachDeps,
  value: { length: number } | string | unknown[],
  expected: number,
  label: string,
): void {
  failingAssert(
    deps,
    value.length === expected,
    label,
    `expected length=${expected} actual=${value.length}`,
  );
}

function failingAssert(deps: AttachDeps, ok: boolean, label: string, detail: string): void {
  if (ok) return;
  pushAssertion(deps, deps.getCurrentEntry(), { label, ok: false, detail });
  throw new AssertionError(`${label}: ${detail}`);
}

async function callJudgeVerdict(
  deps: Pick<AttachDeps, "emitAugment"> & {
    judgeUsages: JudgeUsage[];
    judgePrices: JudgePrices | undefined;
  },
  p: {
    attachTo: ActionEntry;
    message: string;
    rubric: string;
    label: string;
    maxTokens?: number;
  },
): Promise<JudgeVerdict> {
  const verdict = await judgeLLM({
    message: p.message,
    rubric: p.rubric,
    maxTokens: p.maxTokens,
  });
  deps.judgeUsages.push(verdict.usage);
  const extra = {
    judge: {
      model: verdict.usage.model,
      usage: {
        inputTokens: verdict.usage.inputTokens,
        outputTokens: verdict.usage.outputTokens,
      },
      costUsd: judgeCostUsd(verdict.usage, deps.judgePrices),
    },
  };
  if (verdict.verdict === "pass") {
    pushAssertion(deps, p.attachTo, { label: p.label, ok: true, extra });
    return verdict;
  }
  pushAssertion(deps, p.attachTo, { label: p.label, ok: false, detail: verdict.reasoning, extra });
  throw new AssertionError(`${p.label}: ${verdict.reasoning}`);
}

async function callJudgeJson<T>(
  judgeUsages: JudgeUsage[],
  p: { message: string; prompt: string; returnType: string; label: string; maxTokens?: number },
): Promise<JudgeVerdictJson<T>> {
  const result = await judgeLLMJson<T>({
    message: p.message,
    prompt: p.prompt,
    returnType: p.returnType,
    maxTokens: p.maxTokens,
  });
  judgeUsages.push(result.usage);
  return result;
}

async function callJudgeRaw(
  judgeUsages: JudgeUsage[],
  p: { prompt: string; label: string; maxTokens?: number },
): Promise<JudgeVerdictRaw> {
  const result = await judgeLLMRaw(p.prompt, { maxTokens: p.maxTokens });
  judgeUsages.push(result.usage);
  return result;
}

async function getCursor(): Promise<number> {
  const snap = await getQaBusState(BUS_URL);
  return snap.cursor;
}
