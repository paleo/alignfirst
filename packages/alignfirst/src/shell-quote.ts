import { escapeControlCharacters } from "./project/format.js";

export function quoteShell(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  if (escapeControlCharacters(value) === value) return `'${value.replaceAll("'", "'\\''")}'`;
  // ANSI-C quoting keeps a control character on the command's line.
  return `$'${Array.from(value, escapeAnsiC).join("")}'`;
}

// A control character becomes its UTF-8 bytes: `\u` only decodes under a UTF-8 locale.
function escapeAnsiC(character: string): string {
  if (character === "\\" || character === "'") return `\\${character}`;
  if (escapeControlCharacters(character) === character) return character;
  return Array.from(
    Buffer.from(character),
    (byte) => `\\x${byte.toString(16).padStart(2, "0")}`,
  ).join("");
}
