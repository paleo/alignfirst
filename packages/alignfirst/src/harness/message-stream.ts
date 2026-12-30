import { asString, isRecord } from "../json-value.js";

export function parseEventLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return { type: "unparsed", raw: line };
  }
}

export function renderMessageContent(event: Record<string, unknown>): string | undefined {
  const message = event.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return;
  const parts: string[] = [];
  for (const block of message.content) {
    const rendered = renderBlock(block);
    if (rendered !== undefined && rendered !== "") parts.push(rendered);
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function renderBlock(block: unknown): string | undefined {
  if (!isRecord(block)) return;
  switch (block.type) {
    case "text":
      return asString(block.text);
    case "tool_use":
      return `[tool: ${asString(block.name) ?? "?"}] ${compactJson(block.input)}`;
    case "tool_result":
      return `[tool result] ${truncate(renderToolResult(block.content), 500)}`;
    default:
      return;
  }
}

function renderToolResult(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((block) => (isRecord(block) ? (asString(block.text) ?? "") : "")).join("");
  }
  return compactJson(content);
}

export function compactJson(value: unknown): string {
  try {
    return truncate(JSON.stringify(value) ?? "", 500);
  } catch {
    return "";
  }
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
