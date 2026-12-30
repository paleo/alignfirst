import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

/** The deadline of a catalog command. */
export const CATALOG_TIMEOUT_MS = 30_000;
const CATALOG_MAX_BUFFER = 8 * 1024 * 1024;
const CATALOG_KILL_GRACE_MS = 5_000;
const LF = 0x0a;

export interface ModelCatalog {
  run(context: ModelDiscoveryContext): Promise<CatalogOutput>;
  isSignInRequired(output: CatalogOutput): boolean;
  /** The native ids, as the command lists them. */
  parse(stdout: string): readonly string[];
  /** The texts a pattern matches, each with the selector it launches. Absent: each id is both. */
  toModels?(ids: readonly string[]): readonly CatalogModel[];
  /** The directory whose model list is its own, for a working directory. */
  scope?(cwd: string): string | undefined;
}

export interface ModelDiscoveryContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  // The selected profile's name, absent for the built-in defaults.
  profile?: string;
}

export type ModelCatalogRunner = (context: ModelDiscoveryContext) => Promise<CatalogOutput>;

// A catalog command that ran to completion, whatever its exit code.
export interface CatalogOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

// A text that a pattern matches, and the selector that launches its model.
export interface CatalogModel {
  text: string;
  selector: string;
}

export interface CatalogCommand {
  name: string;
  args: readonly string[];
  // Written to stdin, which stays open until `readLine` asks to end it. Without input, stdin closes
  // at once.
  input?: string;
  readLine?(line: string): CatalogLineAction | undefined;
}

// `endInput` closes the command's stdin; an error fails the command.
export type CatalogLineAction = "endInput" | Error;

// The catalog command reports that the harness has no signed-in account or credentials.
export class ModelSignInRequiredError extends Error {}

/** Its message is a diagnostic that the CLI prints as written. */
export class CatalogDiagnosticError extends Error {}

export function toCatalogModel(selector: string): CatalogModel {
  return { text: selector, selector };
}

export function nonblankLines(output: string): string[] {
  return output.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

// A catalog command runs under a deadline and an output limit in bytes. A failure stops buffering
// and settles once the process has exited.
export function runCatalogCommand(
  command: CatalogCommand,
  context: ModelDiscoveryContext,
): Promise<CatalogOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.name, command.args, { cwd: context.cwd, env: context.env });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let failing = false;
    const fail = (error = catalogFailure()): void => {
      if (failing) return;
      failing = true;
      clearTimeout(deadline);
      stopChild(child, () => reject(error));
    };
    const collect = (chunks: Buffer[], chunk: Buffer): boolean => {
      if (failing) return false;
      bytes += chunk.length;
      if (bytes > CATALOG_MAX_BUFFER) fail();
      else chunks.push(chunk);
      return !failing;
    };
    const readLines = createLineReader((line) => {
      const action = failing ? undefined : command.readLine?.(line);
      if (action instanceof Error) fail(action);
      else if (action === "endInput") child.stdin.end();
    });
    const deadline = setTimeout(() => fail(), CATALOG_TIMEOUT_MS);
    child.on("error", () => fail());
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      if (collect(stdout, chunk)) readLines(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.on("close", (code) => {
      if (failing) return;
      clearTimeout(deadline);
      if (code === null) {
        reject(catalogFailure());
        return;
      }
      const decode = (chunks: Buffer[]) => Buffer.concat(chunks).toString("utf8");
      resolve({ exitCode: code, stdout: decode(stdout), stderr: decode(stderr) });
    });
    if (command.input === undefined) child.stdin.end();
    else child.stdin.write(command.input);
  });
}

function catalogFailure(): Error {
  return new Error("The model catalog command failed.");
}

// Closes stdin and sends `SIGTERM`, then `SIGKILL` after a grace. Calls `onExit` once the process
// has exited, so that the caller cannot exit first and leave it running.
function stopChild(child: ChildProcessWithoutNullStreams, onExit: () => void): void {
  // A descendant can still hold the pipes after the child exits.
  const finish = (): void => {
    child.stdout.destroy();
    child.stderr.destroy();
    onExit();
  };
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    finish();
    return;
  }
  child.stdin.end();
  child.kill("SIGTERM");
  const escalation = setTimeout(() => child.kill("SIGKILL"), CATALOG_KILL_GRACE_MS);
  child.once("exit", () => {
    clearTimeout(escalation);
    finish();
  });
}

// Calls `onLine` for each LF-terminated line; an unterminated tail is not a line.
function createLineReader(onLine: (line: string) => void): (chunk: Buffer) => void {
  let partial: Buffer[] = [];
  return (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1; end = chunk.indexOf(LF, start)) {
      onLine(Buffer.concat([...partial, chunk.subarray(start, end)]).toString("utf8"));
      partial = [];
      start = end + 1;
    }
    if (start < chunk.length) partial.push(chunk.subarray(start));
  };
}
