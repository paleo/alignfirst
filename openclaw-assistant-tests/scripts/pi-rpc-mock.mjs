#!/usr/bin/env node
// `pi` in the gateway image. In RPC mode, Pi answers each command while stdin stays open, so this
// front-end forwards each command line as its own mock-cli call and replays the answer. Without
// `--mode rpc`, it behaves like the generic mock-cli shim: one call with the whole stdin.

import { text } from "node:stream/consumers";

const args = process.argv.slice(2);
const runnerUrl = process.env.OPENCLAW_TEST_RUNNER_URL;
if (runnerUrl === undefined || runnerUrl === "") fail("OPENCLAW_TEST_RUNNER_URL is not set");

if (args.some((arg, index) => arg === "--mode" && args[index + 1] === "rpc")) {
  await forwardCommands();
  process.exit(0);
}
const exitCode = await invoke(process.stdin.isTTY ? "" : await text(process.stdin));
process.exit(exitCode);

async function forwardCommands() {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  for await (const chunk of process.stdin) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (line.trim() === "") continue;
      // A nonzero code is a crashed Pi.
      const exitCode = await invoke(line);
      if (exitCode !== 0) process.exit(exitCode);
    }
  }
}

async function invoke(stdin) {
  const url = `${runnerUrl}/mock-cli/invoke`;
  let reply;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cli: "pi", argv: args, cwd: process.cwd(), stdin }),
    });
    if (!response.ok) throw new Error(`runner returned HTTP ${response.status}`);
    reply = await response.json();
  } catch (error) {
    fail(`POST ${url} failed: ${error.message}`);
  }
  if (reply.stdout) process.stdout.write(reply.stdout);
  if (reply.stderr) process.stderr.write(reply.stderr);
  return typeof reply.exitCode === "number" ? reply.exitCode : 1;
}

function fail(message) {
  process.stderr.write(`pi-rpc-mock: ${message}\n`);
  process.exit(127);
}
