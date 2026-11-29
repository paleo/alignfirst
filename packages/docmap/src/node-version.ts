// Runs when everything else fails, on any Node.js the users try: keep it free of APIs newer than
// Node.js 18.
import { readFileSync } from "node:fs";
import { inspect } from "node:util";

// Set to `off` by a CLI that runs another first-party CLI and reports the hint itself.
export const NODE_HINT_VARIABLE = "ALIGNFIRST_NODE_HINT";

const MINIMUM_PATTERN = /^>=\s*(\d+)\.(\d+)\.(\d+)$/;
const RUNNING_PATTERN = /^(\d+)\.(\d+)\.(\d+)/;

// Runs a CLI and, when it fails on a Node.js below the package's `engines` minimum, ends its output
// with the hint. On a supported Node.js, a crash propagates unchanged.
export async function runCli(
  packageJson: URL,
  run: () => number | Promise<number>,
): Promise<number> {
  let code: number;
  try {
    code = await run();
  } catch (error) {
    return reportCrash(packageJson, error);
  }
  const hint = code === 0 ? undefined : unsupportedNodeHint(packageJson);
  if (hint !== undefined) process.stderr.write(`${hint}\n`);
  return code;
}

function reportCrash(packageJson: URL, error: unknown): number {
  const hint = unsupportedNodeHint(packageJson);
  if (hint === undefined) throw error;
  process.stderr.write(`${inspect(error)}\n\n${hint}\n`);
  return 1;
}

// One actionable line when the running Node.js is below the `engines.node` minimum of the package.
export function unsupportedNodeHint(packageJson: URL): string | undefined {
  if (process.versions.bun !== undefined || process.env[NODE_HINT_VARIABLE] === "off") return;
  const minimum = readMinimumNode(packageJson);
  if (minimum === undefined) return;
  const running = parseVersion(RUNNING_PATTERN, process.versions.node);
  if (running === undefined || compareVersions(running, minimum) >= 0) return;
  return (
    `Node.js v${process.versions.node} is not supported. Use Node.js ${formatMinimum(minimum)} ` +
    "or later, or install Bun and tell your agent to use `bunx --bun` instead of `npx -y`."
  );
}

// Only a plain `>=x.y.z` range gives a minimum.
function readMinimumNode(packageJson: URL): number[] | undefined {
  let range: unknown;
  try {
    const pkg = JSON.parse(readFileSync(packageJson, "utf8")) as { engines?: { node?: unknown } };
    range = pkg.engines?.node;
  } catch {
    return;
  }
  return typeof range === "string" ? parseVersion(MINIMUM_PATTERN, range.trim()) : undefined;
}

function parseVersion(pattern: RegExp, text: string): number[] | undefined {
  const match = pattern.exec(text);
  return match === null ? undefined : match.slice(1).map(Number);
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < 3; ++i) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function formatMinimum([major, minor, patch]: number[]): string {
  return patch === 0 ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
}
