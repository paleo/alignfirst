import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type JsonObject,
  type ToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface Step {
  tool?: string;
  arguments?: JsonObject;
  text?: string;
}

// Answers each request with the next scripted step. A Pi under a harness follows STEPS_CHILD, any
// other STEPS_PARENT. Each request's context is written to STEPS_CAPTURE_DIR.
export default function provider(pi: ExtensionAPI) {
  const script =
    process.env.PI_JOBS_HARNESS === "1" ? process.env.STEPS_CHILD : process.env.STEPS_PARENT;
  const steps: Step[] = JSON.parse(script ?? "[]");
  let request = 0;
  pi.registerProvider("steps-fixture", {
    baseUrl: "http://127.0.0.1:1",
    apiKey: "deterministic-not-a-secret",
    api: "fixture",
    models: [
      {
        id: "local",
        name: "local",
        input: ["text"],
        reasoning: true,
        contextWindow: 100_000,
        maxTokens: 8_000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      const step = steps[request++] ?? { text: "unscripted" };
      const directory = process.env.STEPS_CAPTURE_DIR;
      if (directory !== undefined)
        writeFileSync(join(directory, `${process.pid}-${request}.json`), JSON.stringify(context));
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: "pending",
        content: [],
        usage: {
          input: 2,
          output: 3,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 5,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        if (step.tool !== undefined) {
          const toolCall: ToolCall = {
            type: "toolCall",
            id: `steps-${request}`,
            name: step.tool,
            arguments: step.arguments ?? {},
          };
          message.content.push(toolCall);
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
          message.stopReason = "toolUse";
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          const text = step.text ?? "";
          message.content.push({ type: "text", text });
          stream.push({ type: "text_start", contentIndex: 0, partial: message });
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
          stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
          message.stopReason = "stop";
          stream.push({ type: "done", reason: "stop", message });
        }
        stream.end(message);
      });
      return stream;
    },
  });
}
