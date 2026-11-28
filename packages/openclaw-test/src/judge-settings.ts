import { ConfigError } from "./config-error.js";

// The efforts each API accepts: Anthropic's `output_config.effort`, OpenRouter's
// OpenAI-compatible `reasoning_effort`.
const ANTHROPIC_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const OPENROUTER_EFFORTS = ["none", "minimal", ...ANTHROPIC_EFFORTS] as const;

/** Reads a variable; `undefined` when it is unset or empty. */
export type EnvReader = (name: string) => string | undefined;

export type JudgeSettings =
  | (JudgeModel & { provider: "anthropic"; effort?: (typeof ANTHROPIC_EFFORTS)[number] })
  | (JudgeModel & { provider: "openrouter"; effort?: (typeof OPENROUTER_EFFORTS)[number] });

export interface JudgeModel {
  model: string;
  bareModel: string;
  apiKey: string;
}

export interface JudgePrices {
  inputPerMtok: number;
  outputPerMtok: number;
}

/** Validates every judge variable, so `run` fails on the host before any stack starts. */
export function checkJudgeSettings(read: EnvReader): void {
  readJudgeSettings(read);
  readJudgePrices(read);
}

export function readJudgeSettings(read: EnvReader = readProcessEnv): JudgeSettings {
  const model = read("OPENCLAW_TEST_JUDGE_MODEL");
  if (model === undefined) {
    throw new ConfigError(
      'OPENCLAW_TEST_JUDGE_MODEL is not set — set a "provider/model" reference in your project\'s .env.local',
    );
  }
  const { provider, bareModel } = parseJudgeModelRef(model);
  if (provider === "openrouter") {
    const apiKey = readApiKey(read, "OPENROUTER_API_KEY");
    return { provider, model, bareModel, apiKey, effort: readEffort(read, OPENROUTER_EFFORTS) };
  }
  const apiKey = readApiKey(read, "ANTHROPIC_API_KEY");
  return { provider, model, bareModel, apiKey, effort: readEffort(read, ANTHROPIC_EFFORTS) };
}

function parseJudgeModelRef(ref: string): {
  provider: "anthropic" | "openrouter";
  bareModel: string;
} {
  const slash = ref.indexOf("/");
  if (slash < 0) {
    throw new ConfigError(
      `OPENCLAW_TEST_JUDGE_MODEL must be a LiteLLM-style "provider/model" reference (for example, "anthropic/vendor-alpha" or "openrouter/vendor/beta"); got ${JSON.stringify(ref)}`,
    );
  }
  const provider = ref.slice(0, slash);
  const bareModel = ref.slice(slash + 1);
  if (provider !== "anthropic" && provider !== "openrouter") {
    throw new ConfigError(
      `OPENCLAW_TEST_JUDGE_MODEL provider ${JSON.stringify(provider)} is not supported; use "anthropic/" or "openrouter/"`,
    );
  }
  if (!bareModel) {
    throw new ConfigError(
      `OPENCLAW_TEST_JUDGE_MODEL model name is empty after the "${provider}/" prefix`,
    );
  }
  return { provider, bareModel };
}

function readApiKey(read: EnvReader, name: string): string {
  const apiKey = read(name);
  if (apiKey === undefined)
    throw new ConfigError(`${name} is not set — fill in your project's .env.local`);
  return apiKey;
}

function readEffort<T extends string>(read: EnvReader, accepted: readonly T[]): T | undefined {
  const effort = read("OPENCLAW_TEST_JUDGE_EFFORT");
  if (effort === undefined) return;
  const match = accepted.find((value) => value === effort);
  if (match === undefined) {
    throw new ConfigError(
      `OPENCLAW_TEST_JUDGE_EFFORT must be one of ${accepted.join(", ")} for this judge provider; got ${JSON.stringify(effort)}`,
    );
  }
  return match;
}

/** The judge prices; `undefined` (unknown cost) when either is unset. */
export function readJudgePrices(read: EnvReader = readProcessEnv): JudgePrices | undefined {
  const inputPerMtok = readPricePerMtok(read, "OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK");
  const outputPerMtok = readPricePerMtok(read, "OPENCLAW_TEST_JUDGE_OUTPUT_USD_PER_MTOK");
  if (inputPerMtok === undefined || outputPerMtok === undefined) return;
  return { inputPerMtok, outputPerMtok };
}

function readPricePerMtok(read: EnvReader, name: string): number | undefined {
  const raw = read(name);
  if (raw === undefined) return;
  const price = Number(raw);
  if (!Number.isFinite(price) || price < 0) {
    throw new ConfigError(
      `${name} must be a non-negative number of USD per million tokens; got ${JSON.stringify(raw)}`,
    );
  }
  return price;
}

// Compose passes an unset variable through as an empty string.
function readProcessEnv(name: string): string | undefined {
  const value = process.env[name];
  return value === "" ? undefined : value;
}
