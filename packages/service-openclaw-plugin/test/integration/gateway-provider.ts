import { createHash, randomUUID } from "node:crypto";
import type { createBus } from "@alignfirst/openclaw-channel-mock-core";

export const TAKEOVER_MESSAGE = "Take over this thread.";
export const FINALIZER_ANSWER = "ISOLATED_FINALIZER_ANSWER";
export const MARKER = "TARGET_SESSION_STARTED";
export const COMPLETION_REPORT = "NATIVE_COMPLETION_REPORTED";
export const HUMAN_DURING_SEED = "HUMAN_DURING_SEED_REPLY";
export const HUMAN_DURING_SEED_HANDLED = "HUMAN_DURING_SEED_HANDLED";
const SILENT_TOKEN = "HEARTBEAT_OK";
const RESTART_RECOVERY_PROMPT = "Your previous turn was interrupted";
const STARTER_TASK = "Task: preserve this exact starter.";

type Surface = "slack" | "discord";
type Snapshot = ReturnType<ReturnType<typeof createBus>["state"]["getSnapshot"]>;

/** Scripted behaviour of one conversation. */
export interface ConversationOptions {
  answerFinalizer?: boolean;
  nativeExecCompletion?: boolean;
  /** Text that ends the native completion turn. */
  completionEnding?: string;
  duplicateStart?: boolean;
  /** Posts the starter with `thread-create`, then ends the channel turn without a handoff. */
  starterInThreadCreate?: { ending: string };
  /** Sends the starter without `final: false`. */
  defaultStarterFinality?: boolean;
  holdFirstSeed?: boolean;
  silenceAfterClaim?: boolean;
  seedGate?: ProviderGate;
  siblingGate?: ProviderGate;
}

export interface ProviderGate {
  entered: boolean;
  released: boolean;
  hold(): Promise<void>;
  release(): void;
}

export interface ProviderReply {
  id: string;
  content?: string;
  tool?: string;
  arguments?: Record<string, unknown>;
  gate?: ProviderGate;
}

export interface ProviderScript {
  reply(body: Record<string, unknown>): ProviderReply;
  /** Registers a conversation; its ID must not contain another registered ID, case-insensitively. */
  register(conversationId: string, options: ConversationOptions): void;
  releaseGates(): void;
  restart(): void;
}

interface ScriptState {
  instance: string;
  sequence: number;
  conversations: Map<string, ConversationOptions>;
  flows: Map<string, Flow>;
  historicalCalls: Set<string>;
}

interface Flow {
  issued: Map<string, IssuedCall>;
  repeatedStart: boolean;
}

interface IssuedCall {
  name: string;
  arguments: Record<string, unknown>;
}

interface Turn {
  id: string;
  surface: Surface;
  options: ConversationOptions;
  flow: Flow;
  user: string;
  snapshot: Snapshot;
  conversationId: string;
  issued?: IssuedCall;
  resultText?: string;
  status?: unknown;
}

interface Message {
  role?: string;
  content?: unknown;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export function starterFor(conversationId: string): string {
  return `Project: ${conversationId}\n${STARTER_TASK}`;
}

export function createProviderScript(
  surface: Surface,
  bus: ReturnType<typeof createBus>,
): ProviderScript {
  const state: ScriptState = {
    instance: randomUUID().replaceAll("-", "").slice(0, 24),
    sequence: 0,
    conversations: new Map(),
    flows: new Map(),
    historicalCalls: new Set(),
  };
  return {
    register(conversationId, options) {
      for (const registered of state.conversations.keys()) {
        if (
          mentionsConversation(registered, conversationId) ||
          mentionsConversation(conversationId, registered)
        )
          throw new Error(`Conversation IDs overlap: ${registered}, ${conversationId}`);
      }
      state.conversations.set(conversationId, options);
    },
    releaseGates() {
      for (const options of state.conversations.values()) {
        options.seedGate?.release();
        options.siblingGate?.release();
      }
    },
    restart() {
      // Interrupted transcript calls are history, never permission for a new run's effect.
      for (const flow of state.flows.values()) {
        for (const id of flow.issued.keys()) state.historicalCalls.add(id);
      }
      state.flows.clear();
    },
    reply(body) {
      if (body.model !== "handoff-script" || !Array.isArray(body.messages)) {
        throw new Error("Unexpected scripted provider model/messages");
      }
      // Keep IDs alphanumeric and within OpenClaw's 40-character wire limit.
      const id = `${state.instance}${++state.sequence}`;
      const snapshot = bus.state.getSnapshot();
      if (!Array.isArray(body.tools)) {
        const { options } = registeredConversation(state, snapshot, JSON.stringify(body.messages));
        if (options.answerFinalizer) return { id, content: FINALIZER_ANSWER };
        throw new Error("Unexpected isolated finalizer request");
      }
      // The local OpenAI wire messages are checked through their call/result identities below.
      const messages = body.messages as Message[];
      const { prefix, ...current } = readCurrentFlow(messages, state);
      const { conversationId, options } = registeredConversation(state, snapshot, prefix);
      return replyToTurn({ id, surface, options, snapshot, conversationId, ...current });
    },
  };
}

function readCurrentFlow(wireMessages: Message[], state: ScriptState) {
  // The host adds its own user-role rows around the prompt, even after it; they open no turn.
  const messages = wireMessages.filter(
    (message) => message.role !== "user" || !isHostContext(message),
  );
  const boundary = messages.findLastIndex((message) => message.role === "user");
  if (boundary < 0) throw new Error("Provider request has no current user prompt");
  const prefix = JSON.stringify(messages.slice(0, boundary + 1));
  const key = createHash("sha256").update(prefix).digest("hex");
  let flow = state.flows.get(key);
  if (!flow) {
    flow = { issued: new Map(), repeatedStart: false };
    state.flows.set(key, flow);
  }
  const current = messages.slice(boundary + 1);
  const results = currentResults(current, flow, state.historicalCalls);
  const latest = results.at(-1);
  const issued =
    latest?.tool_call_id === undefined ? undefined : flow.issued.get(latest.tool_call_id);
  const resultText = latest === undefined ? undefined : text(latest.content);
  return {
    flow,
    user: text(messages[boundary].content),
    prefix: JSON.stringify(wireMessages),
    issued,
    resultText,
    status: resultText === undefined ? undefined : readStatus(resultText),
  };
}

function isHostContext({ content }: Message): boolean {
  if (typeof content !== "string") return false;
  return (
    content.startsWith("System prompt update. The sections below replace") ||
    (content.startsWith("OpenClaw runtime context:\n") &&
      content.endsWith("End OpenClaw runtime context."))
  );
}

function currentResults(messages: Message[], flow: Flow, historicalCalls: Set<string>): Message[] {
  const calls = messages.flatMap((message) => message.tool_calls ?? []);
  const results = messages.filter(
    (message) => message.role === "tool" && !historicalCalls.has(message.tool_call_id ?? ""),
  );
  for (const result of results) {
    const issued =
      result.tool_call_id === undefined ? undefined : flow.issued.get(result.tool_call_id);
    const call = calls.find((candidate) => candidate.id === result.tool_call_id);
    if (
      !issued ||
      !call ||
      call.function.name !== issued.name ||
      JSON.stringify(JSON.parse(call.function.arguments)) !== JSON.stringify(issued.arguments)
    )
      throw new Error("Tool result does not belong to this flow's issued call");
  }
  return results;
}

function text(content: unknown): string {
  if (typeof content === "string") return content;
  const serialized = JSON.stringify(content);
  if (serialized === undefined) throw new Error("Provider message has no content");
  return serialized;
}

export function readStatus(content: string): unknown {
  try {
    return JSON.parse(content).status;
  } catch {
    return;
  }
}

function replyToTurn(turn: Turn): ProviderReply {
  const { user, options } = turn;
  if (options.nativeExecCompletion && user.includes("Exec completed ("))
    return replyToNativeCompletion(turn);
  if (user.includes("Keep this turn busy."))
    return respond(turn, { content: "NO_REPLY", gate: options.siblingGate });
  if (user.includes("Continue in this same thread."))
    return respond(turn, { content: "SAME_SESSION_CONTINUED" });
  if (user.includes(HUMAN_DURING_SEED))
    return respond(turn, { content: HUMAN_DURING_SEED_HANDLED });
  if (user.includes(TAKEOVER_MESSAGE)) return replyToTakeover(turn);
  if (user.includes(RESTART_RECOVERY_PROMPT)) return respond(turn, { content: SILENT_TOKEN });
  return replyToParent(turn);
}

/** Case-insensitive: some prompts carry the conversation only in a lowercased session key. */
export function mentionsConversation(text: string, conversationId: string): boolean {
  return text.toLowerCase().includes(conversationId.toLowerCase());
}

function registeredConversation(
  state: ScriptState,
  snapshot: Snapshot,
  prompt: string,
): { conversationId: string; options: ConversationOptions } {
  const conversationId = resolveConversationId(snapshot, prompt);
  const options = state.conversations.get(conversationId);
  if (!options) throw new Error(`Unregistered conversation: ${conversationId}`);
  return { conversationId, options };
}

function resolveConversationId(snapshot: Snapshot, prompt: string): string {
  const conversation = snapshot.conversations.findLast((candidate) =>
    mentionsConversation(prompt, candidate.id),
  );
  if (!conversation)
    throw new Error("Provider could not resolve conversation from current segment");
  return conversation.id;
}

function replyToNativeCompletion(turn: Turn): ProviderReply {
  if (!turn.issued)
    return respond(turn, { tool: "thread_handoff", arguments: { action: "claim" } });
  if (!isClaim(turn.issued)) throw new Error("Native completion did not return its own claim");
  if (turn.status === "alreadyClaimed")
    return respond(turn, { content: turn.options.completionEnding ?? COMPLETION_REPORT });
  throw new Error(`Unexpected native completion claim: ${turn.status}`);
}

function isClaim(issued: IssuedCall): boolean {
  return issued.name === "thread_handoff" && issued.arguments.action === "claim";
}

function replyToTakeover(turn: Turn): ProviderReply {
  const { options, issued, status, resultText } = turn;
  if (options.holdFirstSeed) return respond(turn, { content: SILENT_TOKEN });
  if (!issued) return respond(turn, { tool: "thread_handoff", arguments: { action: "claim" } });
  if (isClaim(issued)) {
    if (status === "alreadyClaimed") return respond(turn, { content: SILENT_TOKEN });
    if (status !== "claimed") throw new Error(`Unexpected takeover claim: ${status}`);
    const threadId = resolveThreadId(turn.surface, turn.snapshot, turn.conversationId);
    return respond(turn, {
      tool: "message",
      arguments: {
        action: "read",
        channel: `${turn.surface}-mock`,
        target: `channel:${turn.surface === "slack" ? turn.conversationId : threadId}`,
        threadId,
      },
    });
  }
  if (issued.name === "exec" && resultText?.includes("Command still running"))
    return respond(turn, { content: SILENT_TOKEN });
  if (
    issued.name !== "message" ||
    issued.arguments.action !== "read" ||
    !resultText?.includes(STARTER_TASK)
  )
    throw new Error("Unexpected takeover tool result");
  if (options.nativeExecCompletion)
    return respond(turn, {
      tool: "exec",
      arguments: { command: "sleep 2; printf NATIVE_EXEC_OUTPUT", background: true },
    });
  if (options.silenceAfterClaim) return respond(turn, { content: SILENT_TOKEN });
  return respond(turn, { content: MARKER, gate: options.seedGate });
}

export function resolveThreadId(
  surface: Surface,
  snapshot: Snapshot,
  conversationId: string,
): string {
  const threadId = findThreadId(surface, snapshot, conversationId);
  if (threadId === undefined) throw new Error("Provider could not resolve native thread ID");
  return threadId;
}

export function findThreadId(
  surface: Surface,
  snapshot: Snapshot,
  conversationId: string,
): string | undefined {
  return surface === "slack"
    ? snapshot.messages.find(
        (message) =>
          message.direction === "inbound" &&
          message.threadId === undefined &&
          message.conversation.id === conversationId,
      )?.id
    : snapshot.threads.find((thread) => thread.conversationId === conversationId)?.id;
}

function replyToParent(turn: Turn): ProviderReply {
  const { issued, status, options, flow, resultText } = turn;
  if (issued?.name === "thread_handoff" && issued.arguments.action === "start") {
    if (status === "queued" && options.duplicateStart && !flow.repeatedStart) {
      flow.repeatedStart = true;
      return startHandoff(turn);
    }
    if (status !== "queued" && status !== "alreadyStarted")
      throw new Error(`Unexpected start: ${status}`);
    return respond(turn, { content: "NO_REPLY" });
  }
  const root = turn.snapshot.messages.find(
    (message) =>
      message.direction === "inbound" &&
      message.threadId === undefined &&
      message.conversation.id === turn.conversationId,
  );
  if (!root || !turn.user.includes(root.text))
    throw new Error("Provider current turn does not match its bus inbound");
  if (issued && issued.name !== "message") throw new Error("Unexpected parent tool result");
  const failed = resultText?.includes("planned recoverable starter failure") === true;
  if (
    issued &&
    !failed &&
    (turn.surface === "slack" ||
      issued.arguments.action === "thread-reply" ||
      options.starterInThreadCreate)
  ) {
    if (options.starterInThreadCreate)
      return respond(turn, { content: options.starterInThreadCreate.ending });
    return startHandoff(turn);
  }
  return deliverStarter(turn, root.id);
}

function startHandoff(turn: Turn): ProviderReply {
  return respond(turn, {
    tool: "thread_handoff",
    arguments: {
      action: "start",
      threadId: resolveThreadId(turn.surface, turn.snapshot, turn.conversationId),
    },
  });
}

function deliverStarter(turn: Turn, rootId: string): ProviderReply {
  const finality = turn.options.defaultStarterFinality ? {} : { final: false };
  if (turn.surface === "slack")
    return respond(turn, {
      tool: "message",
      arguments: {
        action: "send",
        target: `channel:${turn.conversationId}`,
        threadId: rootId,
        message: starterFor(turn.conversationId),
        ...finality,
      },
    });
  const thread = turn.snapshot.threads.find(
    (candidate) => candidate.conversationId === turn.conversationId,
  );
  if (thread)
    return respond(turn, {
      tool: "message",
      arguments: {
        action: "thread-reply",
        threadId: thread.id,
        message: starterFor(turn.conversationId),
        ...finality,
      },
    });
  return respond(turn, {
    tool: "message",
    arguments: {
      action: "thread-create",
      target: `channel:${turn.conversationId}`,
      threadName: `${turn.conversationId} work`,
      messageId: rootId,
      ...(turn.options.starterInThreadCreate ? { message: starterFor(turn.conversationId) } : {}),
    },
  });
}

function respond(turn: Turn, next: Omit<ProviderReply, "id">): ProviderReply {
  if (next.tool)
    turn.flow.issued.set(turn.id, { name: next.tool, arguments: next.arguments ?? {} });
  return { id: turn.id, ...next };
}

export function createProviderGate(): ProviderGate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered: false,
    released: false,
    async hold() {
      this.entered = true;
      await promise;
    },
    release() {
      this.released = true;
      release();
    },
  };
}
