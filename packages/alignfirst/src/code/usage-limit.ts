// The sentence of a usage limit. Claude Code's wording comes from refused runs. Those of Codex, Grok
// Build and Antigravity were read in their binaries: no refused run of them was observed, so
// whether this text reaches the error of a run is not verified. Of Pi, it matches only the limit of
// a ChatGPT workspace: the Pi adapter recognizes the others. The pattern bounds what a quote lets
// through.
const USAGE_LIMIT =
  /\bYou(?:['’]ve)? (?:hit|reached) your (?:[\w'’-]{1,20} ){0,4}(?:limit|cap)\b(?: · resets (?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}(?::\d{2})?[ap]m(?: \([A-Za-z_/]{1,40}\))?)?/;
// A later time has no ISO text of four-digit year, which the records and the store hold.
const LATEST_RESET_MS = Date.UTC(9999, 11, 31);

/** A usage limit of the account refused the run. */
export interface UsageLimit {
  /** The reset that the harness announced, when it gave the time. */
  resetsAt?: Date;
}

/** The usage limit that resets at `time`, in epoch milliseconds. An unusable time is dropped. */
export function limitUntil(time: number): UsageLimit {
  return time > 0 && time <= LATEST_RESET_MS ? { resetsAt: new Date(time) } : {};
}

/**
 * The usage limit that an error states, and nothing else of the error: raw provider output may hold
 * a credential.
 */
export function quoteUsageLimit(error: string): string | undefined {
  return USAGE_LIMIT.exec(error)?.[0];
}
