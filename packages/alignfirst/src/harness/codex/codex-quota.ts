import type { ChildProcessWithoutNullStreams } from "node:child_process";

import { isPlainObject } from "../../json-shape.js";
import {
  finiteNumber,
  formatLocalTime,
  type QuotaContext,
  type QuotaProcessAdapter,
  type QuotaReport,
  renderLimitLines,
  runQuotaProcess,
} from "../quota-reader.js";
import { codex } from "./codex.js";

interface RateLimitWindow {
  slot: "Primary" | "Secondary";
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

interface RateLimitBucket {
  windows: RateLimitWindow[];
}

export async function readCodexQuota(
  context: QuotaContext,
  adapter: QuotaProcessAdapter,
  timeoutMs: number,
): Promise<QuotaReport> {
  const response = await requestCodexQuota(context, adapter, timeoutMs);
  return formatCodexQuota(response);
}

function requestCodexQuota(
  context: QuotaContext,
  adapter: QuotaProcessAdapter,
  timeoutMs: number,
): Promise<unknown> {
  const child = adapter.spawn(codex.executable, ["app-server"], {
    cwd: context.cwd,
    env: context.env,
  });
  return exchangeCodexMessages(child, timeoutMs);
}

function exchangeCodexMessages(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<unknown> {
  let stdout = "";
  let initialized = false;
  let response: unknown;
  return runQuotaProcess<unknown>(child, {
    source: codex.name,
    timeoutMs,
    start: initializeCodex,
    stdout(chunk, write) {
      stdout = drainJsonLines(stdout + chunk, (message) => {
        if (response !== undefined) return;
        if (message.id === 0 && !initialized) {
          if (!isPlainObject(message.result) || message.error !== undefined)
            throw new Error(
              `${codex.name} could not initialize quota reading; check native authentication.`,
            );
          initialized = true;
          write({ method: "initialized", params: {} });
          write({ method: "account/rateLimits/read", id: 1 });
        }
        if (message.id !== 1) return;
        if (!initialized || !isPlainObject(message.result) || message.error !== undefined)
          throw new Error(
            `${codex.name} could not read usage limits; check native authentication.`,
          );
        response = message.result;
      });
      return response;
    },
  });
}

function initializeCodex(write: (message: unknown) => void): void {
  write({
    method: "initialize",
    id: 0,
    params: {
      clientInfo: {
        name: "alignfirst",
        title: "AlignFirst Assistant",
        version: "0.0.0",
      },
    },
  });
}

function drainJsonLines(
  buffer: string,
  onMessage: (message: Record<string, unknown>) => void,
): string {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error(`${codex.name} returned malformed quota JSON; check native CLI usage.`);
    }
    if (!isPlainObject(value))
      throw new Error(`${codex.name} returned an unexpected usage response.`);
    onMessage(value);
  }
  return rest;
}

export function formatCodexQuota(
  response: unknown,
  formatTime: (timestampSeconds: number) => string = formatLocalTime,
): QuotaReport {
  const limits = parseCodexBucket(response).windows.map((window) => ({
    label: formatDuration(window),
    usedPercent: window.usedPercent,
    resets: window.resetsAt === null ? undefined : formatTime(window.resetsAt),
  }));
  return { text: `${codex.name} quota\n\n${codex.name}\n${renderLimitLines(limits)}`, limits };
}

function parseCodexBucket(response: unknown): RateLimitBucket {
  if (!isPlainObject(response))
    throw new Error(`${codex.name} returned an unexpected usage response.`);
  const named = response.rateLimitsByLimitId;
  const authoritative = isPlainObject(named) && Object.hasOwn(named, "codex");
  const value = authoritative ? named.codex : response.rateLimits;
  if (isPlainObject(value) && value.limitId != null && value.limitId !== "codex") {
    throw new Error(`${codex.name} returned a different limit bucket; expected the codex bucket.`);
  }
  const bucket = parseBucket(value);
  if (bucket === undefined) {
    throw new Error(
      authoritative
        ? `${codex.name} returned a malformed named codex snapshot with no usage windows; check native CLI usage.`
        : `${codex.name} returned no usage windows for the current account; check native CLI usage.`,
    );
  }
  return bucket;
}

function parseBucket(value: unknown): RateLimitBucket | undefined {
  if (!isPlainObject(value)) return;
  const windows = [
    parseWindow(value.primary, "Primary"),
    parseWindow(value.secondary, "Secondary"),
  ].filter((window): window is RateLimitWindow => window !== undefined);
  if (windows.length === 0) return;
  return { windows };
}

function parseWindow(value: unknown, slot: RateLimitWindow["slot"]): RateLimitWindow | undefined {
  if (!isPlainObject(value) || !finiteNumber(value.usedPercent)) return;
  if (value.usedPercent < 0 || value.usedPercent > 100) return;
  const duration = value.windowDurationMins;
  if (duration != null && (!finiteNumber(duration) || duration <= 0)) return;
  const reset = value.resetsAt;
  if (reset != null && (!finiteNumber(reset) || reset < 0 || reset > 8_640_000_000_000)) return;
  return {
    slot,
    usedPercent: value.usedPercent,
    windowDurationMins: duration ?? null,
    resetsAt: reset ?? null,
  };
}

function formatDuration({ slot, windowDurationMins: minutes }: RateLimitWindow): string {
  if (minutes === null) return `${slot} window`;
  if (minutes % 10_080 === 0) return plural(minutes / 10_080, "week");
  if (minutes % 1_440 === 0) return plural(minutes / 1_440, "day");
  if (minutes % 60 === 0) return plural(minutes / 60, "hour");
  return plural(minutes, "minute");
}

function plural(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}
