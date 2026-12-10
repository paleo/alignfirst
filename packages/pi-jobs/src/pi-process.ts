import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import type { AgentProfile } from "./agents.js";
import { createHarnessLoop, type HarnessAction } from "./harness-loop.js";
import { bounded, createJsonOutput, type ParsedOutput } from "./json-output.js";
import { launchManaged, type ManagedProcess, type ProcessExit } from "./process-tree.js";

const WAKE_TURNS = 10;
const WAKE_PROMPT = "Background jobs ended; their notices are attached. Continue the assignment.";
const SESSION_METADATA = [
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
];

export interface PiAssignment {
  profile: AgentProfile;
  task: string;
  cwd: string;
  model?: string;
  thinking?: string;
}

export interface PiProcessOptions {
  signal: AbortSignal;
  active: () => boolean;
  own: (process: ManagedProcess) => void;
  release: (process: ManagedProcess) => void;
  invocation?: () => Promise<PiInvocation>;
  deadline?: () => number | undefined;
  // Called once Pi has read the handshake and the task is sent.
  started?: (control: ChildControl) => void;
  // Called when the child used its wake turns while its jobs left work for it.
  paused?: (answer: ParsedOutput) => void;
  // Called when a paused child receives more wake turns or Pi accepts a steer, before any later
  // record of Pi is read.
  resumed?: () => void;
}

export interface ChildControl {
  grant: (turns: number) => void;
  // Resolves once Pi has accepted the message; rejects with Pi's refusal or the caller's abort.
  steer: (message: string, signal?: AbortSignal) => Promise<void>;
  // The answer of the latest run.
  answer: () => ParsedOutput;
}

export interface PiInvocation {
  command: string;
  args: string[];
}

export interface PiOutcome extends ParsedOutput {
  status: "succeeded" | "failed" | "cancelled";
  exitCode?: number;
  signal?: string;
}

export async function runPi(
  assignment: PiAssignment,
  options: PiProcessOptions,
): Promise<PiOutcome> {
  const loop = createHarnessLoop({ wakeTurns: WAKE_TURNS, atCap: "pause" });
  const output = createJsonOutput((record) => {
    if (record.type === "response") respond(record);
    act(loop.feed(record));
  });
  const diagnosticDecoder = new StringDecoder("utf8");
  let stderr = "";
  // Set once Pi has answered the handshake, so reads its input.
  let ready = false;
  // The pending steer messages by command id.
  const steers = new Map<string, (refusal?: string) => void>();
  let steerCount = 0;
  let paused = false;
  let failure: string | undefined;
  let cleanupError: string | undefined;
  let managed: ManagedProcess | undefined;
  let directory: string | undefined;
  let stopping: Promise<void> | undefined;
  let stopped!: () => void;
  const stopFinished = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  const stop = () => {
    if (!managed || stopping) return;
    stopping = managed
      .stop(options.deadline?.())
      .catch((error: unknown) => {
        cleanupError = `Cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
      })
      .finally(stopped);
  };
  // Writes one RPC command; refused once the child is stopping or its input has ended.
  const send = (command: Record<string, unknown>): boolean => {
    if (!managed || stopping !== undefined || !managed.child.stdin.writable) return false;
    managed.child.stdin.write(`${JSON.stringify(command)}\n`, "utf8");
    return true;
  };
  const fail = (reason: string) => {
    failure ??= reason;
    stop();
  };
  const act = (action: HarnessAction | undefined) => {
    if (stopping !== undefined) return;
    if (action?.type === "reply" && !ready)
      fail("A Pi extension opened a dialog during startup; nobody can answer it in a harness.");
    else if (action?.type === "reply") send(action.record);
    else if (action?.type === "wake")
      send({ id: "wake", type: "prompt", message: WAKE_PROMPT, streamingBehavior: "steer" });
    else if (action?.type === "finish") managed?.child.stdin.end();
    else if (action?.type === "pause") {
      paused = true;
      options.paused?.(output.assess());
    }
  };
  const resume = () => {
    if (!paused) return;
    paused = false;
    options.resumed?.();
  };
  const control: ChildControl = {
    grant(turns) {
      resume();
      act(loop.grant(turns));
    },
    steer(message, signal) {
      const id = `steer-${++steerCount}`;
      const prompt = `Message from the parent agent:\n${message}\nEnd of message.`;
      if (!send({ id, type: "prompt", message: prompt, streamingBehavior: "steer" }))
        return Promise.reject(new Error("The subagent is ending; it no longer accepts messages."));
      // An interrupted caller stops waiting; Pi's reply is still handled when it comes.
      return new Promise((resolve, reject) => {
        const abort = () =>
          reject(new Error("Steer interrupted; Pi may still deliver the message."));
        signal?.addEventListener("abort", abort, { once: true });
        steers.set(id, (refusal) => {
          steers.delete(id);
          signal?.removeEventListener("abort", abort);
          if (refusal === undefined) resolve();
          else reject(new Error(refusal));
        });
      });
    },
    answer: () => output.assess(),
  };
  // The task follows the handshake. A refused or handled task or wake prompt starts no run, so
  // fails the child; a refused steer fails only its own call.
  const respond = (record: Record<string, unknown>) => {
    if (record.id === "state") {
      if (record.success !== true) return fail(refusal(record));
      ready = true;
      if (send({ id: "task", type: "prompt", message: task })) options.started?.(control);
      return;
    }
    if (record.command !== "prompt") return;
    const refused = record.success !== true || handled(record) ? refusal(record) : undefined;
    const settle = steers.get(String(record.id));
    if (settle === undefined) {
      if (refused !== undefined) fail(refused);
      return;
    }
    if (refused === undefined) resume();
    settle(refused);
  };
  // The envelope keeps a leading slash from being read as a command, and the footer keeps
  // trailing whitespace inside the task.
  const task = `Task:\n${assignment.task}\nEnd of task.`;
  options.signal.addEventListener("abort", stop, { once: true });
  try {
    const invocation = await (options.invocation ?? resolvePiInvocation)();
    directory = await mkdtemp(join(tmpdir(), "pi-jobs-prompt-"));
    const prompt = join(directory, "profile.md");
    await writeFile(prompt, assignment.profile.prompt, { mode: 0o600 });
    const args = [
      ...invocation.args,
      "--mode",
      "rpc",
      "--no-session",
      "--append-system-prompt",
      prompt,
    ];
    if (assignment.model !== undefined) args.push("--model", assignment.model);
    if (assignment.thinking !== undefined) args.push("--thinking", assignment.thinking);
    if (assignment.profile.tools !== undefined) {
      // Pi keeps callable MCP tools unless explicitly excluded, even with --tools.
      args.push("--tools", assignment.profile.tools.join(","));
      if (!assignment.profile.tools.some((tool) => tool.startsWith("mcp__"))) {
        args.push("--exclude-tools", "mcp__*");
      }
    }
    if (options.signal.aborted || !options.active()) return cancelled(output.assess());
    managed = launchManaged({
      command: invocation.command,
      args,
      cwd: assignment.cwd,
      env: childEnv(),
      stdout(chunk) {
        output.feed(chunk);
        if (output.protocolError !== undefined) stop();
      },
      stderr(chunk) {
        stderr = bounded(stderr + diagnosticDecoder.write(chunk), 4 * 1024).text;
      },
      inputError: (error) => fail(`Process I/O error: ${error.message}`),
    });
    options.own(managed);
    const spawnError = await managed.spawned;
    if (spawnError !== undefined) throw spawnError;
    if (options.signal.aborted || !options.active()) stop();
    // Pi reads its input only after the startup handlers of its extensions.
    send({ id: "state", type: "get_state" });
    await Promise.race([managed.exited, stopFinished]);
    if (stopping === undefined) stop();
    await stopping;
    output.end();
    stderr = bounded(stderr + diagnosticDecoder.end(), 4 * 1024).text;
    const parsed = output.assess();
    const exit = terminalState(managed);
    const error =
      cleanupError ??
      failure ??
      parsed.error ??
      (exit.code !== 0
        ? `Pi exited with ${exit.signal ?? exit.code ?? "unknown status"}.`
        : undefined);
    if (cleanupError === undefined) options.release(managed);
    const status =
      options.signal.aborted || !options.active()
        ? "cancelled"
        : error === undefined
          ? "succeeded"
          : "failed";
    return {
      ...parsed,
      status,
      exitCode: exit.code ?? undefined,
      signal: exit.signal ?? undefined,
      error:
        error === undefined
          ? undefined
          : bounded(`${error}${stderr === "" ? "" : `\n${stderr}`}`, 4 * 1024).text,
    };
  } catch (error) {
    if (managed) {
      stop();
      await stopping;
      if (cleanupError === undefined) options.release(managed);
    }
    const diagnostic = `${cleanupError ?? (error instanceof Error ? error.message : String(error))}\n${stderr}`;
    return {
      ...output.assess(),
      status: options.signal.aborted || !options.active() ? "cancelled" : "failed",
      error: bounded(diagnostic, 4 * 1024).text,
    };
  } finally {
    for (const settle of steers.values())
      settle("The subagent ended before accepting the message.");
    options.signal.removeEventListener("abort", stop);
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  }
}

function handled(record: Record<string, unknown>): boolean {
  const data = record.data;
  return (
    typeof data === "object" &&
    data !== null &&
    "disposition" in data &&
    data.disposition === "handled"
  );
}

function refusal(record: Record<string, unknown>): string {
  if (record.success === true) return "An input hook of Pi handled the prompt; no run followed.";
  return bounded(typeof record.error === "string" ? record.error : "Pi refused the command.", 4096)
    .text;
}

function cancelled(parsed: ParsedOutput): PiOutcome {
  return { ...parsed, status: "cancelled", error: "Subagent cancelled before launch." };
}

function terminalState(managed: ManagedProcess): ProcessExit {
  return { code: managed.child.exitCode, signal: managed.child.signalCode };
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PI_JOBS_HARNESS: "1" };
  for (const name of SESSION_METADATA) delete env[name];
  return env;
}

async function resolvePiInvocation(): Promise<PiInvocation> {
  // A host package's declared bin is authority; an arbitrary SDK argv[1] is not.
  const root = getPackageDir();
  const value: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (
    typeof value !== "object" ||
    value === null ||
    !("name" in value) ||
    value.name !== "@earendil-works/pi-coding-agent" ||
    !("bin" in value) ||
    typeof value.bin !== "object" ||
    value.bin === null ||
    !("pi" in value.bin) ||
    typeof value.bin.pi !== "string"
  )
    throw new Error("No supported installed Pi package CLI is available.");
  const cli = resolve(root, value.bin.pi);
  if (!cli.startsWith(`${resolve(root)}/`) || !existsSync(cli))
    throw new Error("Installed Pi CLI entry is missing.");
  const runtime = /^(node|bun)(\.exe)?$/i.test(basename(process.execPath))
    ? process.execPath
    : "node";
  return { command: runtime, args: [cli] };
}
