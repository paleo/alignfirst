import { isPlainObject } from "../../json-shape.js";
import {
  finiteNumber,
  formatIsoTime,
  formatLocalTime,
  type QuotaContext,
  type QuotaLimit,
  type QuotaProcessAdapter,
  type QuotaReport,
  renderLimit,
} from "../quota-reader.js";
import { grok } from "./grok.js";

export async function readGrokQuota(
  context: QuotaContext,
  adapter: QuotaProcessAdapter,
  timeoutMs: number,
): Promise<QuotaReport> {
  const { stdout } = await adapter.execute(grok.executable, ["usage", "--json"], {
    cwd: context.cwd,
    env: context.env,
    timeout: timeoutMs,
    source: grok.name,
  });
  return formatGrokQuota(stdout);
}

function formatGrokQuota(stdout: string): QuotaReport {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error(`${grok.name} returned malformed usage JSON.`);
  }
  if (!isPlainObject(value)) throw new Error(`${grok.name} returned an unexpected usage response.`);
  const { status, plan, period, usedPercent, resetsAt } = value;
  if (status !== "ok" || !finiteNumber(usedPercent)) {
    throw new Error(`${grok.name} could not read the current usage limits.`);
  }
  const limit: QuotaLimit = {
    label: typeof period === "string" ? period : "Usage",
    usedPercent,
    resets: formatIsoTime(resetsAt, formatLocalTime),
  };
  const planLine = typeof plan === "string" ? `Plan: ${plan}\n` : "";
  return { text: `${grok.name} quota\n\n${planLine}${renderLimit(limit)}`, limits: [limit] };
}
