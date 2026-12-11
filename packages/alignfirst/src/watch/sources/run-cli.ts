import { type ExecFileException, execFile } from "node:child_process";
import { existsSync } from "node:fs";

import { type Check, parseShape } from "../../json-shape.js";

const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 1024 * 1024;

export interface PollContext {
  env: NodeJS.ProcessEnv;
  // Aborted when `watch next` exits.
  signal?: AbortSignal;
}

// Runs a platform CLI from the watch's directory and returns its standard output. A failure throws
// an error whose message names the CLI.
export function runCli(
  file: string,
  args: string[],
  dir: string,
  context: PollContext,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd: dir,
        env: context.env,
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        signal: context.signal,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        else reject(describeFailure(file, dir, error, stderr));
      },
    );
    child.stdin?.end();
  });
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

function describeFailure(
  file: string,
  dir: string,
  error: ExecFileException,
  stderr: string,
): Error {
  if (error.name === "AbortError") return error;
  if (error.code === "ENOENT") {
    if (!existsSync(dir)) return new Error(`the directory of the watch is gone: ${dir}`);
    return new Error(`${file} is not installed, or not on PATH.`);
  }
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return new Error(`${file} printed more than 1 MiB.`);
  }
  if (error.killed === true) return new Error(`${file} did not finish within 60 s.`);
  const firstLine = stderr.split("\n").find((line) => line.trim() !== "");
  const status = typeof error.code === "number" ? `exited with code ${error.code}` : "failed";
  return new Error(`${file} ${status}${firstLine === undefined ? "." : `: ${firstLine.trim()}`}`);
}
