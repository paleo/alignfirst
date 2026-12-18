#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

const IPC_DIR = "/var/run/openclaw-test-ipc";
const MAX_OUTPUT_BYTES = 1_048_576;
const POLL_INTERVAL_MS = 100;
const REQUEST_SUFFIX = ".req.json";
const STALE_SUFFIXES = [
  REQUEST_SUFFIX,
  ".req.json.tmp",
  ".req.json.processing",
  ".res.json",
  ".res.json.tmp",
  ".transcript.json",
  ".transcript.json.tmp",
  ".gateway.log",
];

mkdirSync(IPC_DIR, { recursive: true });

// Sweep stale IPC artifacts left by a killed predecessor in the (named-volume,
// persistent) IPC dir, so the next runner cycle starts clean.
try {
  for (const f of readdirSync(IPC_DIR)) {
    if (STALE_SUFFIXES.some((suffix) => f.endsWith(suffix))) {
      try {
        rmSync(`${IPC_DIR}/${f}`, { force: true });
      } catch (err) {
        console.error(`exec-watcher: failed to clean stale IPC file ${f}:`, err);
      }
    }
  }
} catch (err) {
  console.error(`exec-watcher: failed to scan IPC dir ${IPC_DIR}:`, err);
}

async function main() {
  for (;;) {
    let entries;
    try {
      entries = readdirSync(IPC_DIR);
    } catch {
      entries = [];
    }
    const reqFiles = entries.filter((f) => f.endsWith(REQUEST_SUFFIX));
    for (const f of reqFiles) {
      const reqPath = `${IPC_DIR}/${f}`;
      const claimed = `${reqPath}.processing`;
      try {
        renameSync(reqPath, claimed);
      } catch {
        continue;
      }
      processRequest(claimed, f.slice(0, -REQUEST_SUFFIX.length)).catch((err) => {
        console.error("exec-watcher: internal error", err);
      });
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

// The runner polls `<id>.res.json` for the `<id>.req.json` it wrote: the file name carries the ID,
// so an unparsable request still gets its response.
async function processRequest(claimedPath, id) {
  try {
    const raw = readFileSync(claimedPath, "utf8");
    const req = JSON.parse(raw);
    const result = await runChild(req);
    writeResult(id, result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeResult(id, { exitCode: 255, stdout: "", stderr: `watcher error: ${message}` });
  } finally {
    rmSync(claimedPath, { force: true });
  }
}

function runChild(req) {
  const { argv, cwd, env, stdin, timeoutMs = 30_000 } = req;
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...process.env, ...(env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let stdoutDropped = 0;
    let stderrDropped = 0;
    let killedByTimeout = false;

    child.stdout.on("data", (chunk) => {
      const s = chunk.toString();
      if (stdout.length + s.length > MAX_OUTPUT_BYTES) {
        const room = Math.max(0, MAX_OUTPUT_BYTES - stdout.length);
        stdout += s.slice(0, room);
        stdoutDropped += s.length - room;
      } else {
        stdout += s;
      }
    });
    child.stderr.on("data", (chunk) => {
      const s = chunk.toString();
      if (stderr.length + s.length > MAX_OUTPUT_BYTES) {
        const room = Math.max(0, MAX_OUTPUT_BYTES - stderr.length);
        stderr += s.slice(0, room);
        stderrDropped += s.length - room;
      } else {
        stderr += s;
      }
    });

    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();

    const timer = setTimeout(() => {
      killedByTimeout = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 255,
        stdout,
        stderr: `${stderr}\nspawn error: ${err.message}`,
      });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (stdoutDropped > 0) stdout += `\n…[truncated ${stdoutDropped} bytes]`;
      if (stderrDropped > 0) stderr += `\n…[truncated ${stderrDropped} bytes]`;
      if (killedByTimeout) {
        resolve({
          exitCode: 124,
          stdout,
          stderr: `${stderr}\n…[killed by watcher timeout after ${timeoutMs}ms]`,
        });
        return;
      }
      const exitCode = code ?? (signal ? 128 : 1);
      resolve({ exitCode, stdout, stderr });
    });
  });
}

function writeResult(id, result) {
  const finalPath = `${IPC_DIR}/${id}.res.json`;
  const tmp = `${finalPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(result));
  renameSync(tmp, finalPath);
}

void main();
