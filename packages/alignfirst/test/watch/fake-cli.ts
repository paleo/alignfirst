import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The output of one call, keyed by its arguments joined with spaces, a GraphQL query reduced to
// `query`. A missing key exits 1, and `STALLED` never ends.
export type Responses = Record<string, unknown>;

export const STALLED = "stalled";

// The response of a call that the platform refuses, reported as `glab api` does.
export function httpError(status: number): unknown {
  return { httpError: status };
}

export interface FakeCli {
  // PATH with the fake first.
  path: string;
  // Replaces the outputs, e.g. between `watch add` and `watch next`.
  respond(responses: Responses): void;
}

// Writes `<base>/bin/<name>`, a Node script that prints the JSON of the response to its arguments.
export function installFakeCli(base: string, name: string, responses: Responses): FakeCli {
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  const responsesFile = join(bin, `${name}-responses.json`);
  writeFileSync(
    join(bin, name),
    `#!${process.execPath}
const responses = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(responsesFile)}, "utf8"));
const key = process.argv.slice(2).map((arg) => arg.startsWith("query=") ? "query" : arg).join(" ");
if (!Object.hasOwn(responses, key)) {
  process.stderr.write("unexpected arguments: " + key + "\\n");
  process.exit(1);
}
const status = responses[key]?.httpError;
if (status !== undefined) {
  process.stderr.write("glab: " + status + " (HTTP " + status + ")\\n");
  process.exit(1);
}
if (responses[key] === "${STALLED}") setInterval(() => {}, 1000);
else process.stdout.write(JSON.stringify(responses[key]));
`,
    { mode: 0o755 },
  );
  const respond = (next: Responses) => writeFileSync(responsesFile, JSON.stringify(next));
  respond(responses);
  return { path: `${bin}:${process.env.PATH ?? ""}`, respond };
}
