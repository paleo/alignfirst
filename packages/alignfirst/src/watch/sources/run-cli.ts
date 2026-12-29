import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { Readable } from "node:stream";

import type { AlignfirstHome } from "../../alignfirst-home.js";
import { type Check, parseShape } from "../../json-shape.js";

const TIMEOUT_MS = 60_000;
// Per stream, as `maxBuffer` of `execFile`.
const MAX_OUTPUT_BYTES = 1024 * 1024;
// A failed poll's diagnostic fits one line of an event summary.
const MAX_DIAGNOSTIC_CHARACTERS = 500;

export interface PollContext {
  env: NodeJS.ProcessEnv;
  /** It holds the assistant store. */
  alignfirstHome: AlignfirstHome;
  /** The owner of the watch. */
  owner: string;
  /** The command form of the CLI. */
  form: string;
  // Aborted when `watch next` exits or reaches its deadline.
  signal?: AbortSignal;
  // 60 s by default.
  timeoutMs?: number;
}

// Runs a platform CLI from the watch's directory and returns its standard output. A failure throws
// an error whose message names the CLI. The CLI runs in its own process group, killed when it ends,
// times out or is aborted, so no subprocess outlives the poll.
export function runCli(
  file: string,
  args: string[],
  dir: string,
  context: PollContext,
): Promise<string> {
  const { signal, timeoutMs = TIMEOUT_MS } = context;
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: dir,
      env: context.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      killGroup(child);
    };
    const onAbort = () => stop(signal?.reason);
    const timer = setTimeout(
      () => stop(new Error(`${file} did not finish within ${timeoutMs / 1000} s.`)),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted === true) onAbort();
    const stdout = collectOutput(child.stdout, () =>
      stop(new Error(`${file} printed more than 1 MiB.`)),
    );
    const stderr = collectOutput(child.stderr, () =>
      stop(new Error(`${file} printed more than 1 MiB on stderr.`)),
    );
    let settled = false;
    const settle = (exitFailure: Error | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      killGroup(child);
      const error = failure ?? exitFailure;
      if (error === undefined) resolve(stdout());
      else reject(error);
    };
    child.on("error", (error) => settle(describeSpawnFailure(file, dir, error)));
    child.on("close", (code) => {
      settle(code === 0 ? undefined : describeExit(file, code, stderr()));
    });
  });
}

// The stream's bytes, decoded once complete. Past the limit, it calls `onOverflow` and keeps
// nothing more.
function collectOutput(stream: Readable, onOverflow: () => void): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  stream.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_OUTPUT_BYTES) onOverflow();
    else chunks.push(chunk);
  });
  return () => Buffer.concat(chunks).toString("utf8");
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is gone.
  }
}

// Runs a CLI that prints JSON, and checks the shape of what the source reads.
export async function runJsonCli<T>(
  file: string,
  args: string[],
  dir: string,
  context: PollContext,
  check: Check<T>,
): Promise<T> {
  const output = await runCli(file, args, dir, context);
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error(`${file} printed an output that does not parse as JSON.`);
  }
  return parseShape(
    check,
    value,
    (detail) => new Error(`${file} printed an unexpected output: ${detail}.`),
  );
}

function describeSpawnFailure(file: string, dir: string, error: NodeJS.ErrnoException): Error {
  if (error.code !== "ENOENT") return error;
  if (!existsSync(dir)) return new Error(`the directory of the watch is gone: ${dir}`);
  return new Error(`${file} is not installed, or not on PATH.`);
}

// The whole stderr on one line: a CLI may print its error as a JSON document over several lines.
function describeExit(file: string, code: number | null, stderr: string): Error {
  const diagnostic = stderr.replace(/\s+/g, " ").trim();
  const status = code === null ? "failed" : `exited with code ${code}`;
  if (diagnostic === "") return new Error(`${file} ${status}.`);
  const bounded =
    diagnostic.length > MAX_DIAGNOSTIC_CHARACTERS
      ? `${diagnostic.slice(0, MAX_DIAGNOSTIC_CHARACTERS)}…`
      : diagnostic;
  return new Error(`${file} ${status}: ${bounded}`);
}
