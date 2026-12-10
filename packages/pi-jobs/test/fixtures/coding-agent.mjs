import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// A Pi coding agent in RPC mode: it answers `get_state` and runs the prompt, then exits once stdin
// ends.
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const assistant = (text, stopReason = "stop") => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason,
  timestamp: Date.now(),
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
});
const sessionId = randomUUID();
for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line);
  const response = { id: command.id, type: "response", command: command.type, success: true };
  if (command.type === "get_state") emit({ ...response, data: { sessionId } });
  if (command.type !== "prompt") continue;
  emit({ ...response, data: { disposition: "started" } });
  await run(command.message);
}

async function run(prompt) {
  const match = /CASE:(\w+):([^\s]+)/.exec(prompt);
  if (!match) throw new Error("Missing integration assignment");
  const [, mode, gate] = match;
  writeFileSync(`${gate}.pid`, String(process.pid));
  emit({ type: "agent_start" });
  emit({ type: "message_end", message: assistant("PRIVATE-INTERNAL-TRANSCRIPT", "toolUse") });
  if (mode === "cancel") process.on("SIGTERM", () => {});
  while (!existsSync(gate)) await new Promise((resolve) => setTimeout(resolve, 10));
  emit({ type: "message_end", message: assistant(`FINAL:${mode}`) });
  emit({ type: "agent_settled", aborted: false });
}
