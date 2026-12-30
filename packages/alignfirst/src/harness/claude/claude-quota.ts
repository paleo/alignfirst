import { isPlainObject } from "../../json-shape.js";
import type {
  QuotaContext,
  QuotaLimit,
  QuotaProcessAdapter,
  QuotaReport,
} from "../quota-reader.js";
import { claude } from "./claude.js";

const CLAUDE_PRIVACY_OPT_OUTS = [
  "DISABLE_TELEMETRY",
  "DISABLE_ERROR_REPORTING",
  "DISABLE_FEEDBACK_COMMAND",
  "DISABLE_BUG_COMMAND",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
] as const;
// `<label>: <N>% used`, then an optional `resets <text>` at the end of the line.
const CLAUDE_LIMIT_LINE = /^\s*(.+?): (\d+(?:\.\d+)?)% used\b(?:.*?\bresets (.+))?/;

export async function readClaudeQuota(
  context: QuotaContext,
  adapter: QuotaProcessAdapter,
  timeoutMs: number,
): Promise<QuotaReport> {
  const { stdout } = await adapter.execute(
    claude.executable,
    ["-p", "/usage", "--tools", "", "--output-format", "json", "--no-session-persistence"],
    {
      cwd: context.cwd,
      env: translateClaudePrivacyOptOut({ ...context.env }),
      timeout: timeoutMs,
      source: claude.name,
    },
  );
  return parseClaudeQuota(stdout);
}

function translateClaudePrivacyOptOut(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === undefined) return env;
  delete env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
  for (const name of CLAUDE_PRIVACY_OPT_OUTS) env[name] = "1";
  return env;
}

export function parseClaudeQuota(stdout: string): QuotaReport {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error(`${claude.name} returned malformed usage JSON.`);
  }
  if (!isPlainObject(value))
    throw new Error(`${claude.name} returned an unexpected usage response.`);
  const result = value.result;
  if (value.is_error === true || value.subtype !== "success" || typeof result !== "string") {
    throw new Error(`${claude.name} could not read the current usage limits.`);
  }
  const lines: string[] = [];
  const limits: QuotaLimit[] = [];
  for (const line of result.split("\n").map((raw) => raw.trimEnd())) {
    const limit = parseClaudeLimit(line);
    if (limit === undefined) continue;
    lines.push(line);
    limits.push(limit);
  }
  if (limits.length === 0) throw new Error(`${claude.name} returned no usage limits.`);
  return { text: `${claude.name} quota\n\n${lines.join("\n")}`, limits };
}

function parseClaudeLimit(line: string): QuotaLimit | undefined {
  const match = CLAUDE_LIMIT_LINE.exec(line);
  if (match === null) return;
  const [, label, usedPercent, resets] = match;
  return { label, usedPercent: Number(usedPercent), resets };
}
