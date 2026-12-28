import { CliError } from "./cli-error.js";

const DURATION_PATTERN = /^([1-9]\d*)(s|m|h)$/;
const DURATION_UNITS_MS: Readonly<Record<string, number>> = { s: 1_000, m: 60_000, h: 3_600_000 };

/** The milliseconds of `30s`, `5m` or `1h`, the value of `option`. */
export function parseDuration(value: string, option: string): number {
  const match = DURATION_PATTERN.exec(value);
  if (match === null) {
    throw new CliError(`Error: ${option} takes a duration such as 30s, 5m or 1h.`);
  }
  const [, amount, unit] = match;
  return Number(amount) * DURATION_UNITS_MS[unit];
}

export function formatDuration(ms: number): string {
  if (ms % DURATION_UNITS_MS.h === 0) return `${ms / DURATION_UNITS_MS.h}h`;
  if (ms % DURATION_UNITS_MS.m === 0) return `${ms / DURATION_UNITS_MS.m}m`;
  return `${ms / DURATION_UNITS_MS.s}s`;
}
