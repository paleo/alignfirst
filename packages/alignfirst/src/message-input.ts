import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** The text of `--message` or `--message-file <path|->`; undefined without either. */
export function readMessageInput(
  cwd: string,
  message: string | undefined,
  messageFile: string | undefined,
): string | undefined {
  if (messageFile === undefined) return message;
  if (message !== undefined) {
    throw new Error("Error: --message and --message-file are mutually exclusive.");
  }
  return readFileSync(messageFile === "-" ? 0 : resolve(cwd, messageFile), "utf8");
}
