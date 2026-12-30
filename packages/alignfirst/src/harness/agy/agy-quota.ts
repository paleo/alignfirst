import { isPlainObject } from "../../json-shape.js";
import {
  finiteNumber,
  formatIsoTime,
  formatLocalTime,
  type QuotaContext,
  type QuotaLimit,
  type QuotaProcessAdapter,
  type QuotaReport,
  renderLimitLines,
} from "../quota-reader.js";
import { agy } from "./agy.js";

const AGY_WINDOW_LABELS: Readonly<Record<string, string>> = { weekly: "1 week", "5h": "5 hours" };

interface AgyGroup {
  name: string;
  /** Labelled by their window. */
  limits: QuotaLimit[];
}

export async function readAgyQuota(
  context: QuotaContext,
  adapter: QuotaProcessAdapter,
  timeoutMs: number,
): Promise<QuotaReport> {
  const { stdout } = await adapter.execute(
    agy.executable,
    ["-p", "/usage", "--output-format", "json"],
    {
      cwd: context.cwd,
      env: context.env,
      timeout: timeoutMs,
      source: agy.name,
    },
  );
  return formatAgyQuota(stdout);
}

export function formatAgyQuota(
  stdout: string,
  formatTime: (timestampSeconds: number) => string = formatLocalTime,
): QuotaReport {
  const groups = readAgyGroups(stdout)
    .map((group) => parseAgyGroup(group, formatTime))
    .filter((group) => group !== undefined);
  if (groups.length === 0) {
    throw new Error(`${agy.name} returned no usage limits for the current account.`);
  }
  const sections = groups.map(({ name, limits }) => `${name}\n${renderLimitLines(limits)}`);
  return {
    text: `${agy.name} quota\n\n${sections.join("\n")}`,
    limits: groups.flatMap(({ name, limits }) =>
      limits.map((limit) => ({ ...limit, label: `${name}, ${limit.label}` })),
    ),
  };
}

function readAgyGroups(stdout: string): unknown[] {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error(`${agy.name} returned malformed usage JSON; check native CLI usage.`);
  }
  const command = isPlainObject(value) ? value.command : undefined;
  const data = isPlainObject(command) ? command.data : undefined;
  const groups = isPlainObject(data) ? data.groups : undefined;
  if (!Array.isArray(groups)) throw new Error(`${agy.name} returned an unexpected usage response.`);
  return groups;
}

// A group without any valid bucket is omitted.
function parseAgyGroup(
  group: unknown,
  formatTime: (timestampSeconds: number) => string,
): AgyGroup | undefined {
  if (!isPlainObject(group) || typeof group.name !== "string" || !Array.isArray(group.buckets))
    return;
  const limits = group.buckets
    .map((bucket) => parseAgyBucket(bucket, formatTime))
    .filter((limit) => limit !== undefined);
  if (limits.length === 0) return;
  return { name: group.name, limits };
}

function parseAgyBucket(
  bucket: unknown,
  formatTime: (timestampSeconds: number) => string,
): QuotaLimit | undefined {
  if (!isPlainObject(bucket)) return;
  const remaining = bucket.remaining_fraction;
  if (!finiteNumber(remaining) || remaining < 0 || remaining > 1) return;
  const window = typeof bucket.window === "string" ? bucket.window : "unknown window";
  const label = Object.hasOwn(AGY_WINDOW_LABELS, window) ? AGY_WINDOW_LABELS[window] : window;
  return {
    label,
    usedPercent: Math.round((1 - remaining) * 100),
    resets: formatIsoTime(bucket.reset_time, formatTime),
  };
}
