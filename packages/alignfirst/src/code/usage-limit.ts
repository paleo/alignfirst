// The sentence of a usage limit. Claude Code's wording comes from refused runs. Those of Codex, Grok
// Build and Antigravity were read in their binaries: no refused run of them was observed, so
// whether this text reaches the error of a run is not verified. Pi relays its provider's error,
// which no wording here covers. The pattern bounds what a quote lets through.
const USAGE_LIMIT =
  /\bYou(?:['’]ve)? (?:hit|reached) your (?:[\w'’-]{1,20} ){0,4}(?:limit|cap)\b(?: · resets (?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}(?::\d{2})?[ap]m(?: \([A-Za-z_/]{1,40}\))?)?/;

/** A usage limit of the account refused the run. */
export interface UsageLimit {
  /** The reset that the harness announced, when it gave the time as data. */
  resetsAt?: Date;
}

/**
 * The usage limit that an error states, and nothing else of the error: raw provider output may hold
 * a credential.
 */
export function quoteUsageLimit(error: string): string | undefined {
  return USAGE_LIMIT.exec(error)?.[0];
}
