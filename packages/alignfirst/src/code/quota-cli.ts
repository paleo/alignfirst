import type { Output } from "../context.js";
import { errorMessage } from "../errors.js";
import { nativeDirectory } from "../harness/harness.js";
import type { QuotaLimit } from "../harness/quota-reader.js";
import { codingAgent, isQuotaSource, type QuotaSource } from "../harness/registry.js";
import type { AssistantSettings } from "../settings.js";
import { entryName, GLOBAL_REALM, type Memory, type MemoryRow } from "../store/memory.js";
import {
  type CodeConfig,
  coveredProfiles,
  type LaunchCaller,
  resolveQuotaConfig,
} from "./code-config.js";
import type { QuotaReader } from "./quota.js";

const FRESHNESS_MINUTES = 15;
const MINUTE_MS = 60_000;

export interface QuotaReadContext extends LaunchCaller {
  cwd: string;
  memory: Memory;
  quotaReader: QuotaReader;
}

export interface QuotaCliContext extends QuotaReadContext {
  stdout: Output;
}

export interface QuotaOptions {
  profile?: string;
  refresh: boolean;
}

export interface ProfileQuota {
  /** The profile name, or `(built-in)`. */
  label: string;
  source: QuotaSource;
  reading: DatedQuotaReading;
}

// A profile whose quota can be read.
interface QuotaProfile {
  label: string;
  entry: string;
  source: QuotaSource;
  env: NodeJS.ProcessEnv;
  // The native directory variable of `env`, which selects the account; null when unset.
  configDir: string | null;
}

/** The payload of a stored reading: the report of the native reader, or its diagnostic. */
export interface QuotaReading {
  source: string;
  configDir: string | null;
  report: string | null;
  /** Empty for a failed reading. */
  limits: QuotaLimit[];
  error: string | null;
}

export interface DatedQuotaReading extends QuotaReading {
  readAt: Date;
}

// Reports the native account limits of each covered profile, from the readings that the sessions of
// the machine share.
export async function showQuota(
  ctx: QuotaCliContext,
  settings: AssistantSettings,
  options: QuotaOptions,
): Promise<number> {
  const quotas = await readProfileQuotas(ctx, settings, options);
  if (quotas.length === 0) {
    ctx.stdout.write("No enabled profile has a quota source.\n");
    return 0;
  }
  const now = new Date();
  const reports = quotas.map((quota) => renderQuota(quota, now));
  ctx.stdout.write(
    "Limits belong to the account of each native CLI; account pairing with the coding agent is not " +
      `verified.\n\n${reports.join("\n")}`,
  );
  return quotas.some(({ reading }) => reading.error !== null) ? 1 : 0;
}

/** The reading of each covered profile, from the remembered readings unless `refresh`. */
export async function readProfileQuotas(
  ctx: QuotaReadContext,
  settings: AssistantSettings,
  options: QuotaOptions,
): Promise<ProfileQuota[]> {
  const profiles = readableProfiles(settings, ctx, options.profile);
  return Promise.all(
    profiles.map(async (profile) => ({
      label: profile.label,
      source: profile.source,
      reading: await obtainReading(ctx, profile, options.refresh),
    })),
  );
}

// A profile named explicitly must have a quota source; the others are left out without one.
function readableProfiles(
  settings: AssistantSettings,
  ctx: QuotaReadContext,
  explicit: string | undefined,
): QuotaProfile[] {
  const covered = coveredProfiles(settings, ctx, explicit);
  const selected = explicit === undefined ? covered.filter(hasQuotaSource) : covered;
  return selected.map((code) => describeQuotaProfile(code, ctx));
}

function hasQuotaSource({ harness, quota }: CodeConfig): boolean {
  return quota === undefined ? isQuotaSource(harness) : quota.source !== "none";
}

function describeQuotaProfile(
  code: CodeConfig,
  { cwd, env: callerEnv }: QuotaReadContext,
): QuotaProfile {
  const label = code.profile ?? "(built-in)";
  const quota = resolveQuotaConfig(code, callerEnv);
  if (quota.source === "none") {
    throw new Error(`Quota is disabled for profile ${JSON.stringify(label)} (quota.source: none).`);
  }
  const { source, env } = quota;
  const configDir = nativeDirectory(codingAgent(source), { cwd, env });
  return { label, entry: quotaEntry(code), source, env, configDir };
}

// `profile:{name}:quota`, or `harness:{harness}:quota` for the built-in defaults.
function quotaEntry({ profile, harness }: CodeConfig): string {
  return entryName([profile === null ? ["harness", harness] : ["profile", profile]], "quota");
}

async function obtainReading(
  ctx: QuotaReadContext,
  profile: QuotaProfile,
  refresh: boolean,
): Promise<DatedQuotaReading> {
  if (!refresh) {
    const stored = toDatedReading(await ctx.memory.read(GLOBAL_REALM, profile.entry));
    if (stored !== undefined && isFresh(stored, profile)) return stored;
  }
  const reading = await readNativeQuota(ctx, profile);
  const row = await ctx.memory.write(GLOBAL_REALM, profile.entry, reading);
  return { ...reading, readAt: row?.updatedAt ?? new Date() };
}

function toDatedReading(row: MemoryRow | undefined): DatedQuotaReading | undefined {
  if (row === undefined || !isQuotaReading(row.payload)) return;
  const { source, configDir, report, limits, error } = row.payload;
  return { source, configDir, report, limits, error, readAt: row.updatedAt };
}

function isQuotaReading(payload: unknown): payload is QuotaReading {
  if (typeof payload !== "object" || payload === null) return false;
  if (!("source" in payload && "configDir" in payload)) return false;
  if (!("report" in payload && "limits" in payload && "error" in payload)) return false;
  const { source, configDir, report, limits, error } = payload;
  return (
    typeof source === "string" &&
    (configDir === null || typeof configDir === "string") &&
    Array.isArray(limits) &&
    ((typeof report === "string" && error === null) ||
      (report === null && typeof error === "string"))
  );
}

function isFresh(reading: DatedQuotaReading, { source, configDir }: QuotaProfile): boolean {
  const ageMs = Date.now() - reading.readAt.getTime();
  return (
    reading.source === source &&
    reading.configDir === configDir &&
    ageMs < FRESHNESS_MINUTES * MINUTE_MS
  );
}

async function readNativeQuota(
  { cwd, quotaReader }: QuotaReadContext,
  { source, env, configDir }: QuotaProfile,
): Promise<QuotaReading> {
  try {
    const { text, limits } = await quotaReader(source, { cwd, env });
    return { source, configDir, report: text, limits, error: null };
  } catch (error) {
    return { source, configDir, report: null, limits: [], error: errorMessage(error) };
  }
}

function renderQuota({ label, source, reading }: ProfileQuota, now: Date): string {
  const age = describeAge(reading.readAt, now);
  return `Profile: ${label}; native source: ${source}; read ${age}\n${describeOutcome(reading)}\n`;
}

function describeAge(readAt: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - readAt.getTime()) / MINUTE_MS);
  return minutes < 1 ? "less than a minute ago" : `${minutes} min ago`;
}

function describeOutcome({ source, report, error }: QuotaReading): string {
  if (report !== null) return report.trimEnd();
  return (
    `Error: ${error} Check that ${source} is installed and authenticated under this quota ` +
    "configuration, then read again with --refresh."
  );
}
